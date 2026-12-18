import { Data, type Effect, type Option } from "effect"
import type { IssueReference } from "./identity.ts"
import type {
  IssueTaskDetail,
  IssueTaskPage,
  IssueTaskPageResult,
  IssueTaskProgress,
  IssueTaskRevision,
  MutationBatchId,
  TaskFilter,
  TaskId,
  TaskPageInput,
  TaskReadQuery,
} from "./model.ts"
import type { TaskMutationError } from "./mutations.ts"
import type {
  TaskChangeSummary,
  TaskIdAllocation,
  TaskMutationContext,
  TaskTransitionError,
} from "./transition.ts"

export class TaskStoreError extends Data.TaggedError("TaskStoreError")<{
  /** Stable failure category safe for the tool and HUD. */
  readonly code:
    | "invalid_input"
    | "invalid_path"
    | "unsupported_schema"
    | "corrupt_state"
    | "busy"
    | "capacity"
    | "closed"
    | "io"
  /** Description without private storage details. */
  readonly message: string
}> {}

export interface TaskApplyContext {
  /** Authenticated caller owning the request namespace. */
  readonly actorId: string
  /** Stable identity reused for retries by this actor. */
  readonly requestId: string
  /** Host clock in milliseconds since the Unix epoch. */
  readonly now: number
  /** Authority to cancel tasks, supplied by the host. */
  readonly cancellation: TaskMutationContext["cancellation"]
}

export interface TaskApplyResult {
  /** A confirmed write, distinct from unknown completion. */
  readonly kind: "saved"
  /** How the store established that the batch was committed. */
  readonly receipt: "committed" | "replayed" | "recovered"
  /** Durable identity shared by the changes in this operation. */
  readonly batchId: MutationBatchId
  /** Resulting revisions of the affected plans. */
  readonly issues: readonly IssueTaskRevision[]
  /** Fields changed per task for presentation and reconciliation. */
  readonly changed: readonly TaskChangeSummary[]
  /** Resolution of batch-local keys to durable task IDs. */
  readonly created: readonly TaskIdAllocation[]
  /** Number of recorded task events in this batch. */
  readonly eventCount: number
}

export class TaskRequestConflictError extends Data.TaggedError(
  "TaskRequestConflictError",
)<{
  /** The actor reused an existing request identity with different input. */
  readonly code: "request_conflict"
  /** Safe explanation for the caller. */
  readonly message: string
}> {}

export class TaskCommitUnknownError extends Data.TaggedError(
  "TaskCommitUnknownError",
)<{
  /** Some or all edits may have persisted; reconcile before retrying. */
  readonly code: "unknown_completion"
  /** Candidate batch to reconcile before attempting another write. */
  readonly batchId: MutationBatchId
  /** Original caller request requiring reconciliation. */
  readonly requestId: string
  /** Safe explanation for the caller. */
  readonly message: string
  /** Underlying failure, not suitable for public display. */
  readonly cause: unknown
}> {}

export type TaskApplyError =
  | TaskStoreError
  | TaskMutationError
  | TaskTransitionError
  | TaskRequestConflictError
  | TaskCommitUnknownError

type StoreEffect<A> = Effect.Effect<A, TaskStoreError>

export interface TaskStore {
  /** Report saved only for a complete batch. Signal uncertain or partial writes with TaskCommitUnknownError. */
  readonly apply: (
    input: unknown,
    context: TaskApplyContext,
  ) => Effect.Effect<TaskApplyResult, TaskApplyError>
  /** Resolve a durable task within its current issue. */
  readonly readTask: (
    issue: IssueReference,
    id: TaskId,
  ) => StoreEffect<Option.Option<IssueTaskDetail>>
  /** A missing plan is distinct from an empty page. */
  readonly readTasks: (
    issue: IssueReference,
    page: TaskPageInput,
    filter?: TaskFilter,
  ) => StoreEffect<Option.Option<IssueTaskPage>>
  /** HUD counts and current task at a single revision. */
  readonly readProgress: (
    issue: IssueReference,
  ) => StoreEffect<Option.Option<IssueTaskProgress>>
  /** Read bounded pages in request order, preserving absent plans. */
  readonly readManyTasks: (
    queries: readonly TaskReadQuery[],
  ) => StoreEffect<readonly IssueTaskPageResult[]>
}
