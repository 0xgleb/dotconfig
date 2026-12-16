import { Effect, type Scope } from "effect"
import {
  createGitHubCliReader,
  createGitHubCliProjectReader,
  createGitHubCliPickupClient,
  createGitHubCliProjectPlacement,
} from "./github-cli.ts"
import { createIssueNextReader, type IssueNextReaderOptions } from "./next.ts"
import { createIssueNextPicker } from "./pickup.ts"
import { createIssueTaskReader } from "./issue-view.ts"
import {
  openSqliteTaskStore,
  type SqliteTaskStoreOptions,
} from "./sqlite-store.ts"
import type { TaskStore, TaskStoreError } from "./store.ts"
import {
  createTaskTool,
  type IssueTaskTool,
  type TaskToolOptions,
  type TaskExecutionOutcome,
} from "./tool.ts"

type HumanBacklog = Pick<
  TaskToolOptions,
  "issueReader" | "nextPicker" | "placeAffected"
>

type Eligibility = NonNullable<IssueNextReaderOptions["eligibility"]>

const githubBacklog = (
  cwd: string,
  tasks: TaskStore,
  eligibility?: Eligibility,
): HumanBacklog => {
  const github = createGitHubCliReader({ cwd })
  return {
    issueReader: createIssueTaskReader({ github, tasks }),
    nextPicker: createIssueNextPicker({
      reader: createIssueNextReader({
        ...(eligibility ? { eligibility } : {}),
        projects: createGitHubCliProjectReader({ cwd }),
        github,
        tasks,
      }),
      pickup: createGitHubCliPickupClient({ cwd }),
    }),
    placeAffected: createGitHubCliProjectPlacement({ cwd }).placeAffected,
  }
}

export interface NativeTaskToolOptions
  extends
    Pick<SqliteTaskStoreOptions, "databasePath" | "busyTimeoutMs">,
    Pick<TaskToolOptions, "contextForCall" | "renderOutput"> {
  /** Bind session continuation reads to the same scoped store as tool calls. */
  readonly bindStore?: (store: TaskStore) => void
  /** Checkout that selects the session workspace. */
  readonly cwd: string
  /** Scoped workspace store. Acquisition errors never select a different store. */
  readonly acquireStore?: (
    cwd: string,
  ) => Effect.Effect<TaskStore, TaskStoreError, Scope.Scope>
  /** Bind ticket lookup and pickup to the same plan source as the HUD. */
  readonly backlog?: (
    cwd: string,
    tasks: TaskStore,
    eligibility?: Eligibility,
  ) => HumanBacklog
  /** Read the active scope anew for each native pickup. */
  readonly eligibility?: Eligibility
  /** Report release failures after draining active calls. */
  readonly onCloseFailure: (error: TaskStoreError) => Effect.Effect<void>
}

export const acquireNativeTaskTool = (
  options: NativeTaskToolOptions,
): Effect.Effect<IssueTaskTool, TaskStoreError, Scope.Scope> => {
  const {
    databasePath,
    busyTimeoutMs,
    acquireStore,
    backlog = githubBacklog,
    eligibility,
    cwd,
    contextForCall,
    renderOutput,
    bindStore,
    onCloseFailure,
  } = options
  const storeOptions = Object.freeze({
    databasePath,
    ...(busyTimeoutMs === undefined ? {} : { busyTimeoutMs }),
  })

  return Effect.gen(function* () {
    yield* Effect.yieldNow()

    const store = yield* acquireStore
      ? acquireStore(cwd)
      : Effect.acquireRelease(openSqliteTaskStore(storeOptions), acquired =>
          acquired.close().pipe(Effect.catchAll(onCloseFailure)),
        )

    const running = new Set<ReturnType<IssueTaskTool["execute"]>>()
    const lifetime = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      controller =>
        Effect.gen(function* () {
          controller.abort()
          yield* Effect.promise(() => Promise.allSettled([...running])).pipe(
            Effect.asVoid,
          )
        }),
    )
    const tool = createTaskTool({
      ...backlog(cwd, store, eligibility),
      store,
      contextForCall,
      renderOutput,
    })
    const execute: IssueTaskTool["execute"] = async (
      id,
      parameters,
      signal,
      onUpdate,
      context,
    ) => {
      if (lifetime.signal.aborted) {
        const outcome: TaskExecutionOutcome = {
          kind: "failed",
          code: "closed",
          message: "Native task scope is closed",
        }
        return {
          content: [{ type: "text", text: "Native task scope is closed." }],
          details: { outcome, output: "complete" },
          isError: true,
        }
      }
      const activeSignal =
        signal === undefined
          ? lifetime.signal
          : AbortSignal.any([signal, lifetime.signal])
      const execution = tool.execute(
        id,
        parameters,
        activeSignal,
        onUpdate,
        context,
      )
      running.add(execution)
      try {
        return await execution
      } finally {
        running.delete(execution)
      }
    }
    bindStore?.(store)
    return { ...tool, execute }
  })
}
