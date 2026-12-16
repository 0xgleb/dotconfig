import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { Either, Schema } from "effect"
import { decodeIssueRepository, decodeIssueReference } from "./identity.ts"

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

export const registerWorkIntake = (pi: ExtensionAPI): void => {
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
    },
  })

  pi.on("agent_settled", (_event, ctx) => {
    const current = load(ctx.sessionManager.getBranch())
    if (current?.mode._tag !== "research" || ctx.hasPendingMessages()) return
    pi.appendEntry(entryType, { ...current, mode: { _tag: "interactive" } })
  })
}
