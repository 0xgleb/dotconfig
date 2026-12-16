import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { Effect, Either, Option } from "effect"
import { issueKey, type IssueReference } from "./identity.ts"
import { currentIssueFromEntries } from "./hud-focus.ts"
import { MAX_TASK_PAGE_SIZE, type TaskId } from "./model.ts"
import type { TaskStore } from "./store.ts"

export interface ContinuationSource {
  /** Store belonging to the active session, absent during teardown. */
  readonly store: () => TaskStore | undefined
  /** Live approval and pause check; a pickup alone is not approval. */
  readonly admit: (issue: IssueReference) => boolean
}

const marker = "issue-tasks.dispatched"

const readyStep = (store: TaskStore, issue: IssueReference) =>
  Effect.gen(function* () {
    let after: TaskId | undefined
    let revision: number | undefined
    const seen = new Set<TaskId>()
    do {
      const page = yield* store.readTasks(issue, {
        limit: MAX_TASK_PAGE_SIZE,
        ...(after ? { after } : {}),
      })
      if (Option.isNone(page) || issueKey(page.value.issue) !== issueKey(issue))
        return
      revision ??= page.value.revision
      if (revision !== page.value.revision) return
      for (const task of page.value.tasks) {
        if (task.status !== "todo" && task.status !== "doing") continue
        const row = yield* store.readTask(issue, task.id)
        if (
          Option.isNone(row) ||
          row.value.revision !== revision ||
          row.value.task.id !== task.id ||
          row.value.task.status !== task.status ||
          issueKey(row.value.issue) !== issueKey(issue)
        )
          return
        let clear = true
        for (const dependency of row.value.dependsOn) {
          const prerequisite = yield* store.readTask(
            dependency.issue,
            dependency.id,
          )
          if (
            Option.isNone(prerequisite) ||
            prerequisite.value.task.id !== dependency.id ||
            issueKey(prerequisite.value.issue) !== issueKey(dependency.issue) ||
            prerequisite.value.task.status !== "done"
          ) {
            clear = false
            break
          }
        }
        if (clear) return task.id
      }
      after = page.value.next ?? undefined
      if (after && seen.has(after)) return
      if (after) seen.add(after)
    } while (after)
  })

export const registerTaskContinuation = (
  pi: Pick<ExtensionAPI, "on">,
  source: ContinuationSource,
): void => {
  pi.on("agent_before_settle", async (event, ctx) => {
    if (
      event.outcome !== "completed" ||
      event.continue ||
      !event.context.canContinue ||
      event.context.pendingMessages.length
    )
      return
    const store = source.store()
    if (!store) return
    const branch = ctx.sessionManager.getBranch()
    const focus = currentIssueFromEntries(branch)
    if (
      Either.isLeft(focus) ||
      focus.right.kind !== "issue" ||
      focus.right.mode !== "implementation"
    )
      return
    const { issue } = focus.right
    const admitted = () =>
      !ctx.signal?.aborted &&
      !ctx.hasPendingMessages() &&
      store === source.store() &&
      source.admit(issue)
    if (!admitted()) return
    const result = await Effect.runPromise(
      Effect.either(readyStep(store, issue)),
    )
    if (!admitted()) return
    if (Either.isLeft(result)) {
      ctx.ui.notify(
        `Task continuation unavailable: ${result.left.code}`,
        "warning",
      )
      return
    }
    const id = result.right
    if (
      !id ||
      branch.some(
        entry =>
          entry.type === "custom" &&
          entry.customType === marker &&
          entry.data === id,
      )
    )
      return
    return {
      continue: true,
      entries: [
        ...event.entries,
        { type: "custom", customType: marker, data: id },
        {
          type: "custom_message",
          customType: "issue-tasks.continue",
          display: true,
          content: `Continue approved work on ${issueKey(issue)}, step ${id}. Read the current task and recheck blockers before acting. This is a scheduling notice, not new authority.`,
        },
      ],
    }
  })
}
