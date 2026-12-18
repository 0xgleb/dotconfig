import { Effect, Either, Option, Schema } from "effect"
import { beadsCli } from "./beads-import.ts"
import {
  decodeIssueReference,
  issueKey,
  type IssueReference,
} from "./identity.ts"
import {
  RevisionSchema,
  StatusSchema,
  TaskIdSchema,
  TextSchema,
  type IssueTaskDetail,
  type IssueTaskProgress,
  type TaskReadQuery,
} from "./model.ts"
import { decodeTaskReadQueries } from "./request.ts"
import { TaskStoreError, type TaskStore } from "./store.ts"
import type { WorkspaceContext } from "./workspace.ts"

const issueSchema = Schema.declare<IssueReference>(
  (value): value is IssueReference => {
    const decoded = decodeIssueReference(value)
    return (
      Either.isRight(decoded) &&
      decoded.right.repository === Reflect.get(Object(value), "repository")
    )
  },
)

const stepSchema = Schema.Struct({
  issue: issueSchema,
  revision: RevisionSchema,
  task: Schema.Struct({
    id: TaskIdSchema,
    text: TextSchema,
    status: StatusSchema,
  }),
  dependsOn: Schema.Array(
    Schema.Struct({ issue: issueSchema, id: TaskIdSchema }),
  ),
})

const rowsSchema = Schema.parseJson(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      description: Schema.String,
      status: Schema.String,
      metadata: Schema.Struct({ pi: stepSchema }),
      dependencies: Schema.optional(
        Schema.Array(
          Schema.Struct({
            issue_id: Schema.String,
            depends_on_id: Schema.String,
            type: Schema.String,
          }),
        ),
      ),
    }),
  ),
)

const invalid = () =>
  new TaskStoreError({
    code: "invalid_input",
    message: "Invalid task reference or query for this workspace",
  })
const corrupt = () =>
  new TaskStoreError({
    code: "corrupt_state",
    message:
      "Beads task status, revision or dependencies disagree with the saved plan",
  })
const unavailable = () =>
  new TaskStoreError({
    code: "io",
    message: "Cannot read the workspace Beads database",
  })

const snapshot = (workspace: WorkspaceContext) =>
  Effect.gen(function* () {
    const db = yield* beadsCli
      .locate(workspace)
      .pipe(Effect.mapError(unavailable))
    const output = yield* beadsCli
      .run(workspace.workspaceRoot, [
        "list",
        "--all",
        "--has-metadata-key",
        "pi",
        "--limit",
        "0",
        "--json",
      ])
      .pipe(Effect.mapError(unavailable))
    const rows = yield* Schema.decodeUnknown(rowsSchema)(output).pipe(
      Effect.mapError(corrupt),
    )
    const tasks = new Map(
      rows.map(row => [row.metadata.pi.task.id, row.metadata.pi]),
    )
    if (tasks.size !== rows.length) return yield* Effect.fail(corrupt())
    const plans = new Map<string, IssueTaskDetail[]>()
    const pending = new Set(tasks.keys())
    for (const row of rows) {
      const step = row.metadata.pi
      const edges = (row.dependencies ?? []).filter(
        edge => edge.type === "blocks",
      )
      const expected = new Set(
        step.dependsOn.map(dep => `${db.prefix}-${dep.id}`),
      )
      if (
        row.id !== `${db.prefix}-${step.task.id}` ||
        row.description !== step.task.text ||
        row.status !== beadsCli.status(step) ||
        expected.size !== step.dependsOn.length ||
        edges.length !== expected.size ||
        edges.some(
          edge =>
            edge.issue_id !== row.id || !expected.delete(edge.depends_on_id),
        ) ||
        step.dependsOn.some(dep => {
          const target = tasks.get(dep.id)
          return (
            !target ||
            issueKey(target.issue) !== issueKey(dep.issue) ||
            dep.issue.repository !== step.issue.repository
          )
        })
      )
        return yield* Effect.fail(corrupt())
      const key = issueKey(step.issue)
      const plan = plans.get(key) ?? []
      if (plan[0] && step.revision !== plan[0].revision)
        return yield* Effect.fail(corrupt())
      plan.push(step)
      plans.set(key, plan)
    }
    while (pending.size) {
      const before = pending.size
      for (const id of pending)
        if (tasks.get(id)?.dependsOn.every(dep => !pending.has(dep.id)))
          pending.delete(id)
      if (pending.size === before) return yield* Effect.fail(corrupt())
    }
    for (const plan of plans.values())
      plan.sort((a, b) => a.task.id.localeCompare(b.task.id))
    return { plans, prefix: db.prefix }
  })

type Snapshot = Effect.Effect.Success<ReturnType<typeof snapshot>>

const pageOf = ({ plans }: Snapshot, { issue, page, filter }: TaskReadQuery) =>
  Effect.gen(function* () {
    const steps = plans.get(issueKey(issue))
    if (
      page.after !== undefined &&
      !steps?.some(step => step.task.id === page.after)
    )
      return yield* Effect.fail(invalid())
    if (!steps?.[0]) return { issue, page: null }
    const matching = steps
      .map(step => step.task)
      .filter(
        task =>
          (!page.after || task.id > page.after) &&
          (!filter?.status ||
            filter.status ===
              (typeof task.status === "string" ? task.status : "blocked")),
      )
    const tasks = matching.slice(0, page.limit)
    const next = matching.length > page.limit ? tasks.at(-1)?.id : null
    if (next === undefined) return yield* Effect.fail(corrupt())
    return { issue, page: { issue, revision: steps[0].revision, tasks, next } }
  })

const progressOf = (
  steps: readonly IssueTaskDetail[],
): Option.Option<IssueTaskProgress> => {
  if (!steps[0]) return Option.none()
  const counts = {
    total: steps.length,
    todo: 0,
    doing: 0,
    done: 0,
    cancelled: 0,
    blocked: 0,
  }
  let currentTask: IssueTaskProgress["currentTask"] = null
  for (const { task } of steps) {
    const { status } = task
    counts[typeof status === "string" ? status : "blocked"]++
    if (status === "done" || status === "cancelled") continue
    if (
      !currentTask ||
      (currentTask.status !== "doing" &&
        (status === "doing" ||
          (status === "todo" && typeof currentTask.status !== "string")))
    )
      currentTask = { ...task, status }
  }
  return Option.some({
    issue: steps[0].issue,
    revision: steps[0].revision,
    counts,
    currentTask,
  })
}

export const openBeadsTaskStore = (workspace: WorkspaceContext) =>
  Effect.gen(function* () {
    yield* beadsCli.locate(workspace).pipe(Effect.mapError(unavailable))
    const local = (issue: IssueReference) =>
      Schema.is(issueSchema)(issue) && issue.repository === workspace.repo
    const readManyTasks: TaskStore["readManyTasks"] = input =>
      Effect.gen(function* () {
        const decoded = decodeTaskReadQueries(input)
        if (
          Either.isLeft(decoded) ||
          decoded.right.some(query => !local(query.issue))
        )
          return yield* Effect.fail(invalid())
        const state = yield* snapshot(workspace)
        return yield* Effect.forEach(decoded.right, query =>
          pageOf(state, query),
        )
      })
    return {
      readManyTasks,
      readTasks: (issue, page, filter) =>
        readManyTasks([{ issue, page, ...(filter ? { filter } : {}) }]).pipe(
          Effect.map(rows => Option.fromNullable(rows[0]?.page)),
        ),
      readTask: (issue, id) =>
        !local(issue) || !Schema.is(TaskIdSchema)(id)
          ? Effect.fail(invalid())
          : snapshot(workspace).pipe(
              Effect.map(({ plans }) =>
                Option.fromNullable(
                  plans.get(issueKey(issue))?.find(step => step.task.id === id),
                ),
              ),
            ),
      readProgress: issue =>
        !local(issue)
          ? Effect.fail(invalid())
          : snapshot(workspace).pipe(
              Effect.map(({ plans }) =>
                progressOf(plans.get(issueKey(issue)) ?? []),
              ),
            ),
    } satisfies Omit<TaskStore, "apply">
  })
