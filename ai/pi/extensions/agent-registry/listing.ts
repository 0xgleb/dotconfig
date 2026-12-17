import { Effect } from "effect"
import {
  RegistryError,
  registrySnapshotForProject,
  type RegistrySnapshot,
  type RegisteredAgent,
} from "./registry.ts"
import { registryListText } from "./presentation.ts"
import { parseRuntimeAgentId } from "./runtime-identity.ts"

export type RegistryWorkerSelection =
  | {
      readonly kind: "runtime-session"
      readonly agentId: string
      readonly workerSessionId: string
      readonly cwd: string
    }
  | { readonly kind: "unsupported-identity"; readonly agentId: string }

export interface RegistryListQuery {
  readonly action: "list"
  readonly project?: string
  readonly role?: string
  readonly limit?: number
  readonly offset?: number
  readonly includeSelection?: boolean
}

export const registryListingResult = (
  snapshot: RegistrySnapshot,
  query: RegistryListQuery,
  agentId: string,
  now: number,
) =>
  Effect.gen(function* () {
    const limit = query.limit === undefined ? 20 : query.limit
    const offset = query.offset === undefined ? 0 : query.offset
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 20 ||
      !Number.isSafeInteger(offset) ||
      offset < 0
    ) {
      return yield* Effect.fail(
        new RegistryError({
          code: "invalid_input",
          message:
            "Listing requires limit 1–20 and nonnegative safe-integer offset.",
        }),
      )
    }
    if (
      query.includeSelection !== undefined &&
      typeof query.includeSelection !== "boolean"
    )
      return yield* Effect.fail(
        new RegistryError({
          code: "invalid_input",
          message: "includeSelection must be boolean.",
        }),
      )
    for (const [name, value] of [
      ["project", query.project],
      ["role", query.role],
    ] as const) {
      if (
        value !== undefined &&
        (typeof value !== "string" ||
          value.trim().length === 0 ||
          value.length > 1024)
      ) {
        return yield* Effect.fail(
          new RegistryError({
            code: "invalid_input",
            message: `Invalid listing ${name}.`,
          }),
        )
      }
    }
    const project = query.project?.trim()
    const role = query.role?.trim()
    const scoped: RegistrySnapshot = project
      ? registrySnapshotForProject(snapshot, project)
      : snapshot
    const leases = scoped.leases.filter(
      lease => role === undefined || lease.role === role,
    )
    const owners = new Set(leases.map(lease => lease.owner.id))
    const agents = (scoped.agents ?? [])
      .filter(agent => role === undefined || owners.has(agent.identity.id))
      .toSorted((left, right) => compareId(left.identity.id, right.identity.id))
    const orderedLeases = leases.toSorted((left, right) =>
      compareId(left.id, right.id),
    )
    const page: RegistrySnapshot = {
      version: 1,
      agents: agents.slice(offset, offset + limit),
      leases: orderedLeases.slice(offset, offset + limit),
    }
    const totals = {
      agents: agents.length,
      roles: orderedLeases.length,
    }
    const returned = {
      agents: page.agents?.length ?? 0,
      roles: page.leases.length,
    }
    const total = Math.max(totals.agents, totals.roles)
    if (offset > 0 && offset >= total) {
      return yield* Effect.fail(
        new RegistryError({
          code: "invalid_input",
          message:
            "Listing offset is outside the current result; restart at offset 0.",
        }),
      )
    }
    const nextOffset = offset + limit < total ? offset + limit : undefined
    const partial = offset > 0 || nextOffset !== undefined
    const counts = `agents: ${returned.agents} of ${totals.agents}; roles: ${returned.roles} of ${totals.roles}`
    const header = `Registry page (${partial ? "partial" : "complete matching registry rows"}) · offset ${offset} · ${counts}`
    const text = registryListText(page, agentId, now)
      .split("\n")
      .map(boundedLine)
      .join("\n")
    const continuation =
      nextOffset === undefined
        ? "End of current matching registry rows."
        : `Next page: repeat the same filters with limit=${limit}, offset=${nextOffset}.`
    const preview = {
      type: "text" as const,
      text: `${header}\n${text}\n${continuation}\nLive offset pagination: results can change between calls; restart at offset 0 after changes. Counts describe registry rows only, not total external backlog or source coverage. Rows are capped at 512 bytes.`,
    }
    const workerSelections =
      query.includeSelection === true
        ? (page.agents ?? []).map(workerSelection)
        : undefined
    const selectionText =
      workerSelections === undefined
        ? undefined
        : JSON.stringify({ workerSelections })
    if (
      selectionText !== undefined &&
      Buffer.byteLength(preview.text, "utf8") +
        Buffer.byteLength(selectionText, "utf8") >
        32_000
    )
      return yield* Effect.fail(
        new RegistryError({
          code: "invalid_input",
          message:
            "Exact worker selection page exceeds 32000 bytes; retry with a lower limit. No selector was truncated.",
        }),
      )
    const content =
      selectionText === undefined
        ? ([preview] satisfies [typeof preview])
        : ([preview, { type: "text" as const, text: selectionText }] satisfies [
            typeof preview,
            typeof preview,
          ])
    return {
      content,
      details: {
        outcome: "success",
        action: query.action,
        kind: "registry-list-page",
        offset,
        limit,
        totals,
        returned,
        partial,
        ...(nextOffset === undefined ? {} : { nextOffset }),
        ...(workerSelections === undefined ? {} : { workerSelections }),
      },
    }
  })

const workerSelection = (agent: RegisteredAgent): RegistryWorkerSelection => {
  const runtime = parseRuntimeAgentId(agent.identity.id)
  return runtime === undefined
    ? { kind: "unsupported-identity", agentId: agent.identity.id }
    : {
        kind: "runtime-session",
        agentId: agent.identity.id,
        workerSessionId: runtime.sessionId,
        cwd: agent.cwd,
      }
}

const compareId = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0

const boundedLine = (text: string): string => {
  const line = text.replace(/[\u0000-\u001f\u007f]/gu, " ")
  if (Buffer.byteLength(line, "utf8") <= 512) return line
  let result = ""
  let bytes = 0
  for (const character of line) {
    const size = Buffer.byteLength(character, "utf8")
    if (bytes + size > 509) break
    result += character
    bytes += size
  }
  return `${result}...`
}
