import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { Data, Effect, Either, Schema } from "effect"
import { decodeIssueReference, issueKey } from "./identity.ts"
import {
  RevisionSchema,
  StatusSchema,
  TaskIdSchema,
  TextSchema,
  type IssueTaskDetail,
} from "./model.ts"
import type { WorkspaceContext } from "./workspace.ts"

export class MigrationError extends Data.TaggedError("MigrationError")<{
  /** Never authorize cutover after an unverified or partial write. */
  readonly code:
    "workspace" | "invalid_plan" | "conflict" | "unavailable" | "unconfirmed"
}> {}

const failure = (code: MigrationError["code"]) =>
  Effect.fail(new MigrationError({ code }))

const location = Schema.Struct({
  path: Schema.String,
  prefix: Schema.String.pipe(Schema.pattern(/^[a-zA-Z0-9_-]+$/u)),
})
const ids = Schema.Array(Schema.Struct({ id: Schema.String }))
const details = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    status: Schema.String,
    description: Schema.String,
    metadata: Schema.Struct({ pi: Schema.Unknown }),
    dependencies: Schema.optional(
      Schema.Array(
        Schema.Struct({ id: Schema.String, dependency_type: Schema.String }),
      ),
    ),
  }),
)

const run = (cwd: string, args: string[], input?: string) =>
  Effect.suspend(() => {
    const result = spawnSync("bd", args, {
      cwd,
      input,
      encoding: "utf8",
      timeout: 30000,
      maxBuffer: 16 * 1024 * 1024,
    })
    if (result.error || result.status !== 0)
      return failure(input === undefined ? "unavailable" : "unconfirmed")
    return Effect.succeed(result.stdout)
  })

const status = ({ task }: IssueTaskDetail) => {
  switch (task.status) {
    case "todo":
      return "open"
    case "doing":
      return "in_progress"
    case "done":
    case "cancelled":
      return "closed"
    default:
      return "blocked"
  }
}

const validPlan = (
  workspace: WorkspaceContext,
  steps: readonly IssueTaskDetail[],
) => {
  const byId = new Map(steps.map(step => [step.task.id, step]))
  if (!steps.length || steps.length > 100 || byId.size !== steps.length)
    return false
  const revisions = new Map<string, number>()
  for (const step of steps) {
    if (
      Either.isLeft(decodeIssueReference(step.issue)) ||
      step.issue.repository !== workspace.repo ||
      !Schema.is(RevisionSchema)(step.revision) ||
      !Schema.is(TaskIdSchema)(step.task.id) ||
      !Schema.is(TextSchema)(step.task.text) ||
      !Schema.is(StatusSchema)(step.task.status)
    )
      return false
    const key = issueKey(step.issue)
    if (revisions.has(key) && revisions.get(key) !== step.revision) return false
    revisions.set(key, step.revision)
    if (
      new Set(step.dependsOn.map(dep => dep.id)).size !== step.dependsOn.length
    )
      return false
    for (const dep of step.dependsOn)
      if (!isDeepStrictEqual(byId.get(dep.id)?.issue, dep.issue)) return false
  }
  const pending = new Set(byId.keys())
  while (pending.size) {
    const count = pending.size
    for (const step of steps)
      if (step.dependsOn.every(dep => !pending.has(dep.id)))
        pending.delete(step.task.id)
    if (pending.size === count) return false
  }
  return true
}

const locate = (workspace: WorkspaceContext) =>
  Effect.gen(function* () {
    if (workspace.backlog.agent !== "beads") return yield* failure("workspace")
    const cwd = workspace.workspaceRoot
    const where = yield* run(cwd, ["where", "--json"])
    const db = yield* Schema.decodeUnknown(Schema.parseJson(location))(
      where,
    ).pipe(Effect.mapError(() => new MigrationError({ code: "workspace" })))
    if (db.path !== join(cwd, ".beads")) return yield* failure("workspace")
    return db
  })

export const beadsCli = { locate, run, status }

/** Import a bounded dependency-closed plan into a quiescent workspace before cutover. */
export const importBeadsPlan = (
  workspace: WorkspaceContext,
  steps: readonly IssueTaskDetail[],
): Effect.Effect<readonly IssueTaskDetail[], MigrationError> =>
  Effect.gen(function* () {
    if (workspace.backlog.agent !== "beads") return yield* failure("workspace")
    if (!validPlan(workspace, steps)) return yield* failure("invalid_plan")
    const cwd = workspace.workspaceRoot
    const db = yield* locate(workspace)
    const key = (id: string) => `${db.prefix}-${id}`
    const rows = steps.map(step => ({
      id: key(step.task.id),
      issue_type: "task",
      title: `${issueKey(step.issue)} ${step.task.id}`,
      description: step.task.text,
      status: status(step),
      metadata: { pi: step },
      dependencies: step.dependsOn.map(dep => ({
        issue_id: key(step.task.id),
        depends_on_id: key(dep.id),
        type: "blocks",
      })),
    }))
    const names = rows.map(row => row.id)
    const output = yield* run(cwd, [
      "list",
      "--all",
      "--id",
      names.join(","),
      "--limit",
      "0",
      "--json",
    ])
    const existing = yield* Schema.decodeUnknown(Schema.parseJson(ids))(
      output,
    ).pipe(Effect.mapError(() => new MigrationError({ code: "unavailable" })))
    const verify = (
      names: readonly string[],
      code: "conflict" | "unconfirmed",
    ) =>
      Effect.gen(function* () {
        const raw = yield* run(cwd, [
          "show",
          "--json",
          "--brief-deps",
          ...names,
        ]).pipe(Effect.mapError(() => new MigrationError({ code })))
        const records = yield* Schema.decodeUnknown(Schema.parseJson(details))(
          raw,
        ).pipe(Effect.mapError(() => new MigrationError({ code })))
        if (records.length !== names.length) return yield* failure(code)
        for (const id of names) {
          const actual = records.find(record => record.id === id)
          const expected = rows.find(row => row.id === id)
          if (
            !actual ||
            !expected ||
            actual.description !== expected.description ||
            actual.status !== expected.status ||
            !isDeepStrictEqual(actual.metadata.pi, expected.metadata.pi)
          )
            return yield* failure(code)
          const dependencies = (actual.dependencies ?? [])
            .filter(dep => dep.dependency_type === "blocks")
            .map(dep => dep.id)
            .sort()
          if (
            !isDeepStrictEqual(
              dependencies,
              expected.dependencies.map(dep => dep.depends_on_id).sort(),
            )
          )
            return yield* failure(code)
        }
      })
    const present = new Set(existing.map(row => row.id))
    if (present.size) yield* verify([...present], "conflict")
    const missing = rows.filter(row => !present.has(row.id))
    if (missing.length) {
      yield* run(
        cwd,
        ["import", "-", "--json"],
        missing.map(row => JSON.stringify(row)).join("\n") + "\n",
      )
      yield* verify(names, "unconfirmed")
    }
    return steps
  })
