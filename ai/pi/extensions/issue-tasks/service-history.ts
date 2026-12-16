import { Either, Option } from "effect"
import { isFibonacciEffort } from "../shared/fibonacci-effort.ts"
import { feedbackPolicy, type History, type Service } from "./feedback.ts"
import { taskNextHudFocus } from "./hud-focus.ts"
import { decodeIssueReference, issueKey } from "./identity.ts"
import { decodeIssueNextQuery, type IssueNextQuery } from "./next.ts"

const record = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const assessments = (details: unknown): readonly unknown[] => {
  if (!record(details) || !record(details.outcome)) return []
  const result = details.outcome.result
  if (!record(result) || !record(result.observation)) return []
  const selection = result.observation.selection
  return record(selection) && Array.isArray(selection.assessments)
    ? selection.assessments
    : []
}

/** Replay only verified pickups in the active branch, never tool text or status guesses. */
export const serviceHistory = (
  entries: readonly unknown[],
  query: IssueNextQuery,
): History => {
  const history = new Map<string, Service>()
  let active: string | undefined
  let pending: { id: string; args: unknown } | undefined
  const seen = new Set<string>()
  for (const entry of entries) {
    if (!record(entry) || entry.type !== "message" || !record(entry.message))
      continue
    const message = entry.message
    if (message.role === "user") {
      active = undefined
      pending = undefined
    }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      const service = active === undefined ? undefined : history.get(active)
      if (active !== undefined && service)
        history.set(active, feedbackPolicy.update(service, "served"))
      for (const call of message.content) {
        if (
          !record(call) ||
          call.type !== "toolCall" ||
          call.name !== "task" ||
          !record(call.arguments) ||
          call.arguments.action !== "next"
        )
          continue
        active = undefined
        pending = undefined
        if (typeof call.id !== "string" || !call.id || seen.has(call.id))
          continue
        seen.add(call.id)
        const parsed = decodeIssueNextQuery(call.arguments.query)
        if (
          Either.isRight(parsed) &&
          parsed.right.repository === query.repository &&
          parsed.right.project === query.project &&
          (parsed.right.mode ?? "implementation") ===
            (query.mode ?? "implementation")
        )
          pending = { id: call.id, args: call.arguments }
      }
    }
    if (
      !pending ||
      message.role !== "toolResult" ||
      message.toolName !== "task" ||
      message.toolCallId !== pending.id
    )
      continue
    const focus = taskNextHudFocus(pending.args, message.details)
    pending = undefined
    if (
      Either.isLeft(focus) ||
      Option.isNone(focus.right) ||
      focus.right.value.kind !== "issue"
    )
      continue
    active = issueKey(focus.right.value.issue)
    const counted = new Set<string>()
    for (const row of assessments(message.details)) {
      if (
        !record(row) ||
        row.kind !== "eligible" ||
        !isFibonacciEffort(row.effort)
      )
        continue
      const decoded = decodeIssueReference(row.issue)
      if (
        Either.isLeft(decoded) ||
        decoded.right.repository !== query.repository
      )
        continue
      const key = issueKey(decoded.right)
      if (counted.has(key)) continue
      counted.add(key)
      const state =
        history.get(key) ??
        feedbackPolicy.admit({ issue: decoded.right, effort: row.effort })
      history.set(
        key,
        feedbackPolicy.update(state, key === active ? "dispatched" : "missed"),
      )
    }
  }
  return history
}
