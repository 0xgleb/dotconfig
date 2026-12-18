import { Data, Effect, Either, Option, Schema } from "effect"
import { isDeepStrictEqual } from "node:util"
import type { History } from "./feedback.ts"
import {
  decodeIssueRepository,
  issueKey,
  type IssueReference,
  type IssueRepository,
} from "./identity.ts"
import {
  MAX_GITHUB_PROJECT_PAGE_SIZE,
  type GitHubProjectReader,
  type GitHubProjectItem,
  type GitHubSchedulingProject,
  type GitHubInProgressTarget,
  type GitHubProjectStatusTarget,
} from "./github-project-read.ts"
import type { GitHubUser } from "./github-user.ts"
import {
  MAX_GITHUB_ISSUE_PAGE_SIZE,
  type GitHubIssueReader,
  type GitHubReadError,
} from "./github-read.ts"
import {
  MAX_ISSUE_SELECTION_CANDIDATES,
  selectIssueAssignment,
  type IssueAssignmentSelection,
  type IssueSelectionCandidate,
  type IssueSelectionError,
} from "./selector.ts"
import {
  MAX_TASK_PAGE_SIZE,
  type IssueTask,
  type TaskAddress,
  type TaskStatus,
} from "./model.ts"
import type { TaskStore, TaskStoreError } from "./store.ts"

export interface IssueNextQuery {
  readonly repository: IssueRepository
  readonly project: GitHubSchedulingProject
  readonly mode?: "implementation" | "review"
}

export interface IssueNextProgress {
  readonly stage: "project" | "issues" | "tasks"
  readonly reads: number
}

export class IssueNextReadError extends Data.TaggedError("IssueNextReadError")<{
  readonly code:
    | "invalid_request"
    | "inconsistent_readback"
    | "capacity"
    | "observer_unavailable"
    | "unavailable"
  readonly message: string
}> {}

export type IssueNextReadFailure =
  IssueNextReadError | GitHubReadError | TaskStoreError | IssueSelectionError

export type IssueNextObserver = (
  progress: IssueNextProgress,
) => Effect.Effect<void, IssueNextReadError>

export interface IssueNextReaderOptions {
  /** Snapshot session eligibility before scanning the project. */
  readonly eligibility?: () => (
    project: GitHubSchedulingProject,
    issueKey: string,
  ) => boolean
  readonly projects: GitHubProjectReader
  readonly github: Pick<GitHubIssueReader, "get">
  readonly tasks: Pick<TaskStore, "readTasks" | "readTask">
}

export interface IssueNextObservation {
  readonly selection: IssueAssignmentSelection
  readonly viewer: GitHubUser
  readonly inProgress: GitHubInProgressTarget
  readonly review?: { readonly status: GitHubProjectStatusTarget }
  readonly refineOptions?: readonly GitHubProjectStatusTarget["optionId"][]
  readonly inReviewOptions?: readonly GitHubProjectStatusTarget["optionId"][]
  readonly selected: ProjectIssue | null
  readonly excludedAssignments: readonly {
    readonly issue: IssueReference
    readonly assignees: readonly GitHubUser[]
  }[]
}

export interface IssueNextReader {
  readonly read: (
    input: unknown,
    observe?: IssueNextObserver,
    history?: History,
  ) => Effect.Effect<IssueNextObservation, IssueNextReadFailure>
  readonly next: (
    input: unknown,
    observe?: IssueNextObserver,
  ) => Effect.Effect<IssueAssignmentSelection, IssueNextReadFailure>
}

const readError = (code: IssueNextReadError["code"]): IssueNextReadError =>
  new IssueNextReadError({
    code,
    message: {
      invalid_request:
        "Next issue requires a qualified repository, an existing Project alias, and optional implementation/review mode",
      inconsistent_readback:
        "Issue selection sources changed or returned inconsistent qualified coverage",
      capacity: "Complete issue selection exceeds the source read budget",
      observer_unavailable: "Issue selection progress could not be reported",
      unavailable: "Issue selection source is unavailable",
    }[code],
  })

const QuerySchema = Schema.Struct({
  repository: Schema.Unknown,
  project: Schema.Literal("personal", "dataclique"),
  mode: Schema.optional(Schema.Literal("implementation", "review")),
})

export const decodeIssueNextQuery = (input: unknown) =>
  Either.try({
    try: () =>
      Either.gen(function* () {
        const raw = yield* Schema.decodeUnknownEither(QuerySchema, {
          onExcessProperty: "error",
        })(input).pipe(Either.mapLeft(() => readError("invalid_request")))
        const repository = yield* decodeIssueRepository(raw.repository).pipe(
          Either.mapLeft(() => readError("invalid_request")),
        )
        return Object.freeze({
          repository,
          project: raw.project,
          ...(raw.mode === undefined ? {} : { mode: raw.mode }),
        })
      }),
    catch: () => readError("invalid_request"),
  }).pipe(Either.flatMap(result => result))

type ProjectIssue = Extract<GitHubProjectItem, { readonly kind: "issue" }>

const addressKey = (address: TaskAddress): string =>
  `${issueKey(address.issue)}/${address.id}`

/** Reads observations only; the result never grants execution or closes issues. */
export const createIssueNextReader = (
  options: IssueNextReaderOptions,
): IssueNextReader => {
  const captured = Either.try({
    try: () => ({
      eligibility: options.eligibility,
      project: options.projects.read,
      issue: options.github.get,
      pages: options.tasks.readTasks,
      task: options.tasks.readTask,
    }),
    catch: () => readError("unavailable"),
  })

  const read: IssueNextReader["read"] = (input, observe, history) =>
    Effect.gen(function* () {
      yield* Effect.yieldNow()
      const query = yield* decodeIssueNextQuery(input)
      const ports = yield* captured
      const eligible = ports.eligibility?.()
      let reads = 0
      let taskCount = 0
      let relationCount = 0

      const call = <A, E>(
        stage: IssueNextProgress["stage"],
        action: () => Effect.Effect<A, E>,
      ): Effect.Effect<A, E | IssueNextReadError> =>
        Effect.gen(function* () {
          if (reads >= MAX_ISSUE_SELECTION_CANDIDATES)
            return yield* Effect.fail(readError("capacity"))
          reads += 1
          if (observe !== undefined)
            yield* Effect.suspend(() =>
              observe(Object.freeze({ stage, reads })),
            ).pipe(
              Effect.mapError(() => readError("observer_unavailable")),
              Effect.catchAllDefect(() =>
                Effect.fail(readError("observer_unavailable")),
              ),
            )
          return yield* Effect.suspend(action).pipe(
            Effect.catchAllDefect(() => Effect.fail(readError("unavailable"))),
          )
        })

      const revisions = new Map<string, number | null>()
      const recordRevision = (
        issue: IssueReference,
        revision: number | null,
      ) => {
        const key = issueKey(issue)
        if (
          (revision !== null &&
            (!Number.isSafeInteger(revision) || revision < 0)) ||
          (revisions.has(key) && revisions.get(key) !== revision)
        )
          return Effect.fail(readError("inconsistent_readback"))
        revisions.set(key, revision)
        return Effect.void
      }

      const states = new Map<
        string,
        { readonly state: "open" | "closed"; readonly updatedAt: string }
      >()
      const metadata = (
        issue: IssueReference,
        after?: string,
        limit = MAX_GITHUB_ISSUE_PAGE_SIZE,
      ) =>
        Effect.gen(function* () {
          const result = yield* call("issues", () =>
            ports.issue({
              issue,
              related: {
                limit,
                ...(after === undefined ? {} : { blockedByAfter: after }),
              },
            }),
          )
          const detail = result.detail
          if (
            issueKey(result.issue) !== issueKey(issue) ||
            detail === null ||
            issueKey(detail.issue) !== issueKey(issue)
          )
            return yield* Effect.fail(readError("inconsistent_readback"))
          const previous = states.get(issueKey(issue))
          if (
            previous !== undefined &&
            (previous.state !== detail.state ||
              previous.updatedAt !== detail.updatedAt)
          )
            return yield* Effect.fail(readError("inconsistent_readback"))
          states.set(issueKey(issue), {
            state: detail.state,
            updatedAt: detail.updatedAt,
          })
          return {
            state: detail.state,
            issues: detail.blockedBy.issues.map(reference =>
              Object.freeze({ ...reference }),
            ),
            pageInfo: detail.blockedBy.pageInfo,
          }
        })

      const dependencies = (item: ProjectIssue) =>
        Effect.gen(function* () {
          let after: string | undefined
          let blocked = false
          const cursors = new Set<string>()
          const seen = new Set<string>()
          while (true) {
            const page = yield* metadata(item.issue, after)
            if (page.state !== item.state)
              return yield* Effect.fail(readError("inconsistent_readback"))
            for (const issue of page.issues) {
              const key = issueKey(issue)
              if (seen.has(key))
                return yield* Effect.fail(readError("inconsistent_readback"))
              seen.add(key)
              relationCount += 1
              if (relationCount > MAX_ISSUE_SELECTION_CANDIDATES)
                return yield* Effect.fail(readError("capacity"))
              const known = states.get(key)
              const state =
                known === undefined
                  ? (yield* metadata(issue, undefined, 1)).state
                  : known.state
              if (state === "open") blocked = true
            }
            if (!page.pageInfo.hasNextPage) break
            const next = page.pageInfo.endCursor
            if (cursors.has(next))
              return yield* Effect.fail(readError("inconsistent_readback"))
            cursors.add(next)
            after = next
          }
          return blocked ? ("blocked" as const) : ("clear" as const)
        })

      const taskStates = new Map<string, TaskStatus>()
      const prerequisiteDone = (address: TaskAddress) =>
        Effect.gen(function* () {
          const key = addressKey(address)
          const known = taskStates.get(key)
          if (known !== undefined) return known === "done"
          const read = yield* call("tasks", () =>
            ports.task(address.issue, address.id),
          )
          if (Option.isNone(read))
            return yield* Effect.fail(readError("inconsistent_readback"))
          const detail = read.value
          if (
            issueKey(detail.issue) !== issueKey(address.issue) ||
            detail.task.id !== address.id
          )
            return yield* Effect.fail(readError("inconsistent_readback"))
          yield* recordRevision(detail.issue, detail.revision)
          taskStates.set(key, detail.task.status)
          return detail.task.status === "done"
        })

      const runnable = (issue: IssueReference, row: IssueTask) =>
        Effect.gen(function* () {
          const read = yield* call("tasks", () => ports.task(issue, row.id))
          if (Option.isNone(read))
            return yield* Effect.fail(readError("inconsistent_readback"))
          const detail = read.value
          if (
            issueKey(detail.issue) !== issueKey(issue) ||
            detail.task.id !== row.id ||
            !isDeepStrictEqual(detail.task.status, row.status)
          )
            return yield* Effect.fail(readError("inconsistent_readback"))
          yield* recordRevision(detail.issue, detail.revision)
          relationCount += detail.dependsOn.length
          if (relationCount > MAX_ISSUE_SELECTION_CANDIDATES)
            return yield* Effect.fail(readError("capacity"))
          for (const address of detail.dependsOn)
            if (!(yield* prerequisiteDone(address))) return false
          return true
        })

      const blockers = (issue: IssueReference) =>
        Effect.gen(function* () {
          let after: IssueTask["id"] | undefined
          let unfinished = false
          let ready = false
          const cursors = new Set<string>()
          const seen = new Set<string>()
          while (true) {
            const result = yield* call("tasks", () =>
              ports.pages(issue, {
                limit: MAX_TASK_PAGE_SIZE,
                ...(after === undefined ? {} : { after }),
              }),
            )
            if (Option.isNone(result)) {
              yield* recordRevision(issue, null)
              break
            }
            const page = result.value
            if (issueKey(page.issue) !== issueKey(issue))
              return yield* Effect.fail(readError("inconsistent_readback"))
            yield* recordRevision(issue, page.revision)
            for (const row of page.tasks) {
              if (seen.has(row.id))
                return yield* Effect.fail(readError("inconsistent_readback"))
              seen.add(row.id)
              taskCount += 1
              if (taskCount > MAX_ISSUE_SELECTION_CANDIDATES)
                return yield* Effect.fail(readError("capacity"))
              taskStates.set(addressKey({ issue, id: row.id }), row.status)
              if (row.status === "done" || row.status === "cancelled") continue
              unfinished = true
              if (!ready && typeof row.status === "string")
                ready = yield* runnable(issue, { ...row })
            }
            if (page.next === null) break
            if (cursors.has(page.next) || page.tasks.at(-1)?.id !== page.next)
              return yield* Effect.fail(readError("inconsistent_readback"))
            cursors.add(page.next)
            after = page.next
          }
          return unfinished && !ready
            ? ("blocked" as const)
            : ("clear" as const)
        })

      const items: ProjectIssue[] = []
      const excludedAssignments: {
        readonly issue: IssueReference
        readonly assignees: readonly GitHubUser[]
      }[] = []
      let viewer: GitHubUser | undefined
      let inProgress: GitHubInProgressTarget | undefined
      let review: { readonly status: GitHubProjectStatusTarget } | undefined
      let statusOptions:
        ReadonlyMap<GitHubProjectStatusTarget["optionId"], string> | undefined
      const itemIds = new Set<string>()
      const issueIds = new Set<string>()
      const cursors = new Set<string>()
      let after: string | undefined
      while (true) {
        const page = yield* call("project", () =>
          ports.project({
            project: query.project,
            page: {
              limit: MAX_GITHUB_PROJECT_PAGE_SIZE,
              ...(after === undefined ? {} : { after }),
            },
          }),
        )
        if (
          page.project !== query.project ||
          (viewer !== undefined &&
            (viewer.id !== page.viewer.id ||
              viewer.login !== page.viewer.login)) ||
          (inProgress !== undefined &&
            (inProgress.projectId !== page.inProgress.projectId ||
              inProgress.fieldId !== page.inProgress.fieldId ||
              inProgress.optionId !== page.inProgress.optionId))
        )
          return yield* Effect.fail(readError("inconsistent_readback"))
        viewer = Object.freeze({ ...page.viewer })
        inProgress = Object.freeze({ ...page.inProgress })
        const currentOptions = new Map(
          page.statusOptions.map(option => [option.id, option.name]),
        )
        if (
          statusOptions !== undefined &&
          (statusOptions.size !== currentOptions.size ||
            [...statusOptions].some(
              ([id, name]) => currentOptions.get(id) !== name,
            ))
        )
          return yield* Effect.fail(readError("inconsistent_readback"))
        statusOptions = currentOptions
        const refineOptions = new Set(
          page.statusOptions
            .filter(option => option.name.toLowerCase() === "refine")
            .map(option => option.id),
        )
        const reviewOptions = page.statusOptions.filter(
          option => option.name.toLowerCase() === "in review",
        )
        if (query.mode === "review") {
          const option = reviewOptions[0]
          if (reviewOptions.length !== 1 || option === undefined)
            return yield* Effect.fail(readError("unavailable"))
          if (review !== undefined && review.status.optionId !== option.id)
            return yield* Effect.fail(readError("inconsistent_readback"))
          review = Object.freeze({
            status: Object.freeze({ ...inProgress, optionId: option.id }),
          })
        }
        for (const item of page.items) {
          if (itemIds.has(item.itemId))
            return yield* Effect.fail(readError("inconsistent_readback"))
          itemIds.add(item.itemId)
          if (itemIds.size > MAX_ISSUE_SELECTION_CANDIDATES)
            return yield* Effect.fail(readError("capacity"))
          if (item.kind !== "issue") continue
          const key = issueKey(item.issue)
          if (issueIds.has(key))
            return yield* Effect.fail(readError("inconsistent_readback"))
          issueIds.add(key)
          if (item.issue.repository !== query.repository) continue
          if (eligible && !eligible(query.project, key)) continue
          if (item.status !== null && refineOptions.has(item.status)) continue
          if (
            query.mode !== "review" &&
            reviewOptions.some(option => option.id === item.status)
          )
            continue
          if (query.mode === "review") {
            if (review === undefined)
              return yield* Effect.fail(readError("inconsistent_readback"))
            if (item.status !== review.status.optionId) continue
          }
          if (
            query.mode !== "review" &&
            item.assignees.some(user => user.id !== page.viewer.id)
          ) {
            excludedAssignments.push(
              Object.freeze({
                issue: Object.freeze({ ...item.issue }),
                assignees: Object.freeze(
                  item.assignees.map(user => Object.freeze({ ...user })),
                ),
              }),
            )
            continue
          }
          items.push(
            Object.freeze({
              ...item,
              issue: Object.freeze({ ...item.issue }),
              priority: Object.freeze({ ...item.priority }),
              effort: Object.freeze({ ...item.effort }),
              assignees: Object.freeze(
                item.assignees.map(user => Object.freeze({ ...user })),
              ),
            }),
          )
        }
        if (!page.pageInfo.hasNextPage) break
        if (cursors.has(page.pageInfo.endCursor))
          return yield* Effect.fail(readError("inconsistent_readback"))
        cursors.add(page.pageInfo.endCursor)
        after = page.pageInfo.endCursor
      }

      if (
        viewer === undefined ||
        inProgress === undefined ||
        statusOptions === undefined
      )
        return yield* Effect.fail(readError("inconsistent_readback"))

      const candidates: IssueSelectionCandidate[] = []
      for (const item of items)
        candidates.push({
          issue: item.issue,
          state: item.state,
          priority: item.priority,
          effort: item.effort,
          eligibility: {
            dependencies: yield* dependencies(item),
            blockers: yield* blockers(item.issue),
          },
        })

      const selection = yield* selectIssueAssignment(
        {
          scope: items.map(item => item.issue),
          coverage: "complete",
          candidates,
        },
        history,
      )
      let selected: ProjectIssue | null = null
      if (selection.kind === "selected") {
        const observed = items.find(
          item => issueKey(item.issue) === issueKey(selection.issue),
        )
        if (observed === undefined)
          return yield* Effect.fail(readError("inconsistent_readback"))
        selected = observed
      }
      return Object.freeze({
        selection,
        selected,
        viewer,
        inProgress,
        ...(review === undefined ? {} : { review }),
        refineOptions: Object.freeze(
          [...statusOptions]
            .filter(([, name]) => name.toLowerCase() === "refine")
            .map(([id]) => id),
        ),
        inReviewOptions: Object.freeze(
          [...statusOptions]
            .filter(([, name]) => name.toLowerCase() === "in review")
            .map(([id]) => id),
        ),
        excludedAssignments: Object.freeze(excludedAssignments),
      })
    }).pipe(Effect.catchAllDefect(() => Effect.fail(readError("unavailable"))))

  return Object.freeze({
    read,
    next: (input: unknown, observe?: IssueNextObserver) =>
      read(input, observe).pipe(Effect.map(result => result.selection)),
  })
}
