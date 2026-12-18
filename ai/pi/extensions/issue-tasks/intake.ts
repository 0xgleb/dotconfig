import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { Either, Option, Schema } from "effect"
import { configuredTaskProject } from "./github-project-read.ts"
import {
  decodeIssueRepository,
  decodeIssueReference,
  issueKey,
} from "./identity.ts"
import { currentIssueFromEntries } from "./hud-focus.ts"

const entryType = "issue-tasks.scope"
const repository = Schema.String.pipe(
  Schema.filter(value => Either.isRight(decodeIssueRepository(value))),
)
const mode = Schema.Union(
  Schema.TaggedStruct("interactive", {}),
  Schema.TaggedStruct("research", {}),
  Schema.TaggedStruct("autonomous", { repository }),
)

const validTarget = (text: string) => {
  const [kind, name, ...extra] = text.split(" ")
  if (!name || extra.length) return false
  if (kind === "project") return name === "personal" || name === "dataclique"
  if (kind === "workstream") return Either.isRight(decodeIssueRepository(name))
  const [repo, number, ...rest] = name.split("#")
  return (
    kind === "outcome" &&
    rest.length === 0 &&
    String(Number(number)) === number &&
    Either.isRight(
      decodeIssueReference({ repository: repo, number: Number(number) }),
    )
  )
}

const scope = Schema.Struct({
  mode,
  suspended: Schema.Array(Schema.String.pipe(Schema.filter(validTarget))),
})

type Scope = typeof scope.Type

const load = (entries: readonly unknown[]): Scope | undefined => {
  const entry = entries.findLast(
    item =>
      typeof item === "object" &&
      item !== null &&
      "type" in item &&
      item.type === "custom" &&
      "customType" in item &&
      item.customType === entryType,
  )
  if (entry === undefined)
    return { mode: { _tag: "interactive" }, suspended: [] }
  if (typeof entry !== "object" || !entry || !("data" in entry))
    return undefined
  return Either.getOrUndefined(Schema.decodeUnknownEither(scope)(entry.data))
}

/** Capture the active branch's eligibility once per selection, not per candidate. */
export const pickupScope = (entries: readonly unknown[]) => {
  const state = load(entries)
  const suspended = new Set(state?.suspended)
  return (project: string, outcome: string): boolean => {
    if (!state || state.mode._tag === "research") return false
    const repo = outcome.split("#")[0]
    if (state.mode._tag === "autonomous" && state.mode.repository !== repo)
      return false
    return (
      !suspended.has(`project ${project}`) &&
      !suspended.has(`workstream ${repo}`) &&
      !suspended.has(`outcome ${outcome}`)
    )
  }
}

const describe = (state: Scope) =>
  [
    state.mode._tag === "autonomous"
      ? `autonomous ${state.mode.repository}`
      : state.mode._tag,
    ...state.suspended.map(item => `suspended: ${item}`),
  ].join("\n")

const usage =
  "/work status | interactive | research REQUEST | autonomous OWNER/REPO | suspend/resume project NAME, workstream OWNER/REPO or outcome OWNER/REPO#N"

export const registerWorkIntake = (
  pi: ExtensionAPI,
  admit: () => boolean = () => false,
  urgentActive: () => boolean = () => false,
): void => {
  let queued = false
  const dispatch = (ctx: ExtensionContext, state: Scope) => {
    if (
      urgentActive() ||
      !queued ||
      !ctx.isIdle() ||
      ctx.hasPendingMessages() ||
      !admit() ||
      state.mode._tag !== "autonomous"
    )
      return
    const repo = state.mode.repository
    const binding = configuredTaskProject(repo)
    if (Either.isLeft(binding) || Option.isNone(binding.right)) {
      queued = false
      ctx.ui.notify(`No configured backlog for ${repo}.`, "warning")
      return
    }
    const project = binding.right.value.project
    if (
      state.suspended.includes(`project ${project}`) ||
      state.suspended.includes(`workstream ${repo}`)
    )
      return
    queued = false
    pi.sendMessage(
      {
        customType: "issue-tasks.pickup",
        content: `Autonomous pickup for ${repo}: use task next with ${JSON.stringify({ repository: repo, project })}. Only work on a verified selection within existing authority. Stop on no selection, uncertainty or a blocker.`,
        display: true,
      },
      { triggerTurn: true, deliverAs: "followUp" },
    )
  }

  let unsubscribe: (() => void) | undefined

  pi.on("session_start", (_event, ctx) => {
    unsubscribe?.()
    unsubscribe = pi.events.on("issue-tasks.continuation-probe", probe => {
      if (
        !probe ||
        typeof probe !== "object" ||
        !("issue" in probe) ||
        !("approved" in probe) ||
        urgentActive() ||
        probe.approved !== false ||
        !admit()
      )
        return
      const issue = decodeIssueReference(probe.issue)
      if (Either.isLeft(issue)) return

      const branch = ctx.sessionManager.getBranch()
      const state = load(branch)
      if (
        state?.mode._tag !== "autonomous" ||
        state.mode.repository !== issue.right.repository
      )
        return
      const binding = configuredTaskProject(issue.right.repository)
      if (Either.isLeft(binding) || Option.isNone(binding.right)) return
      const key = issueKey(issue.right)
      if (!pickupScope(branch)(binding.right.value.project, key)) return

      const boundary = branch.findLastIndex(
        entry => entry.type === "custom" && entry.customType === entryType,
      )
      const focus = currentIssueFromEntries(branch.slice(boundary + 1))
      if (
        Either.isRight(focus) &&
        focus.right.kind === "issue" &&
        focus.right.mode === "implementation" &&
        issueKey(focus.right.issue) === key
      )
        probe.approved = true
    })
  })

  pi.on("session_shutdown", () => {
    unsubscribe?.()
    unsubscribe = undefined
    queued = false
  })
  pi.registerCommand("work", {
    description: usage,
    handler: async (args, ctx) => {
      const current = load(ctx.sessionManager.getBranch())
      if (!current)
        return ctx.ui.notify(
          "Invalid saved work scope; pickup suspended.",
          "error",
        )
      const text = args.trim()
      if (!text || text === "status")
        return ctx.ui.notify(describe(current), "info")
      const [command, ...parts] = text.split(/\s+/u)
      const target = parts.join(" ").toLowerCase()
      let next: Scope
      if (command === "interactive" && !target)
        next = { ...current, mode: { _tag: "interactive" } }
      else if (
        command === "autonomous" &&
        Either.isRight(decodeIssueRepository(target))
      )
        next = { ...current, mode: { _tag: "autonomous", repository: target } }
      else if (command === "research" && target) {
        if (!ctx.isIdle() || ctx.hasPendingMessages())
          return ctx.ui.notify(
            "Start a research pool when the current run has settled.",
            "warning",
          )
        queued = false
        pi.appendEntry(entryType, { ...current, mode: { _tag: "research" } })
        pi.sendUserMessage(text.slice(command.length).trim(), {
          deliverAs: "followUp",
        })
        return
      } else if (
        (command === "suspend" || command === "resume") &&
        validTarget(target)
      ) {
        const suspended = new Set(current.suspended)
        if (command === "suspend") suspended.add(target)
        else suspended.delete(target)
        next = { ...current, suspended: [...suspended] }
      } else return ctx.ui.notify(usage, "warning")
      pi.appendEntry(entryType, next)
      ctx.ui.notify(describe(next), "info")
      if (command === "autonomous") queued = true
      if (command === "interactive") queued = false
      dispatch(ctx, next)
    },
  })

  pi.on("agent_settled", (event, ctx) => {
    const current = load(ctx.sessionManager.getBranch())
    if (event.aborted) queued = false
    if (!current || urgentActive() || ctx.hasPendingMessages()) return
    if (current.mode._tag === "research") {
      pi.appendEntry(entryType, { ...current, mode: { _tag: "interactive" } })
      return
    }
    dispatch(ctx, current)
  })
}
