import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { Effect, Either } from "effect"
import { parseGoalCommand, parseStoredGoal, type GoalState } from "./goal.ts"

interface GoalHost {
  /** Current branch's goal, including any displaced run's counters. */
  readonly current: () => GoalState | undefined
  /** Live session admission at the safe command boundary. */
  readonly admit: () => boolean
  /** Save a goal and optionally start its next turn. */
  readonly save: (state: GoalState, ctx: ExtensionContext, run: boolean) => void
}

const entryType = "classified-workflows.urgent"

type Checkpoint = { readonly goal: GoalState; readonly previous?: GoalState }

export const registerUrgent = (
  pi: Pick<ExtensionAPI, "registerCommand" | "appendEntry" | "on">,
  host: GoalHost,
) => {
  let checkpoint: Checkpoint | undefined
  let pending: symbol | undefined
  const active = () => !!checkpoint || !!pending

  const restore = (ctx: ExtensionContext) => {
    pending = undefined
    checkpoint = undefined
    const entry = ctx.sessionManager
      .getBranch()
      .findLast(row => row.type === "custom" && row.customType === entryType)
    if (entry?.type !== "custom") return
    const data: unknown = entry.data
    if (!data || typeof data !== "object" || !("goal" in data)) return
    const goal = parseStoredGoal(data.goal)
    const current = host.current()
    if (
      goal?.status !== "active" ||
      current?.status !== "active" ||
      current.startedAt !== goal.startedAt ||
      current.condition !== goal.condition
    )
      return
    const previous =
      "previous" in data ? parseStoredGoal(data.previous) : undefined
    checkpoint = {
      goal,
      ...(previous?.status === "active" ? { previous } : {}),
    }
  }

  const cancelWaiting = () => {
    pending = undefined
  }

  pi.on("agent_settled", event => {
    if (event.aborted) cancelWaiting()
  })
  pi.on("session_start", (_event, ctx) => restore(ctx))
  pi.on("session_tree", (_event, ctx) => restore(ctx))
  pi.on("session_shutdown", () => {
    pending = undefined
    checkpoint = undefined
  })

  for (const name of ["urgent", "asap"]) {
    pi.registerCommand(name, {
      description:
        "Temporarily pursue one goal at the next safe boundary; /goal clear cancels it",
      handler: async (args, ctx) => {
        if (active() || !host.admit())
          return ctx.ui.notify(
            "Urgent goal unavailable while paused or already preempting.",
            "warning",
          )
        const parsed = Effect.runSync(Effect.either(parseGoalCommand(args)))
        if (Either.isLeft(parsed) || parsed.right.action !== "set")
          return ctx.ui.notify(
            `Usage: /${name} REQUEST (up to 4,000 characters)`,
            "warning",
          )
        const request = Symbol()
        pending = request
        try {
          if (!ctx.isIdle()) await ctx.waitForIdle()
          if (
            pending !== request ||
            ctx.signal?.aborted ||
            !ctx.isIdle() ||
            ctx.hasPendingMessages() ||
            !host.admit()
          )
            return
          const previous = host.current()
          const goal: GoalState = {
            status: "active",
            condition: parsed.right.condition,
            startedAt: Date.now(),
            turns: 0,
            tokens: 0,
          }
          checkpoint = {
            goal,
            ...(previous?.status === "active" ? { previous } : {}),
          }
          pi.appendEntry(entryType, checkpoint)
          host.save(goal, ctx, true)
        } finally {
          if (pending === request) pending = undefined
        }
      },
    })
  }

  const finish = (ctx: ExtensionContext) => {
    pending = undefined
    const current = host.current()
    if (
      !checkpoint ||
      !current ||
      current.status === "active" ||
      current.startedAt !== checkpoint.goal.startedAt ||
      current.condition !== checkpoint.goal.condition
    )
      return false
    const { previous } = checkpoint
    checkpoint = undefined
    if (previous) host.save(previous, ctx, false)
    pi.appendEntry(entryType, null)
    return true
  }

  return { active, finish, cancelWaiting, waiting: () => !!pending }
}
