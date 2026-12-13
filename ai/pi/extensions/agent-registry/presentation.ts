import { basename } from "node:path"
import type {
  AgentIdentity,
  Lease,
  RegistryRequest,
  RegistrySnapshot,
} from "./registry.ts"

const compact: (text: string, limit?: number) => string = (
  text,
  limit = 120,
) => {
  const singleLine = text.replace(/\s+/g, " ").trim()
  if (singleLine.length <= limit) return singleLine
  const prefix = singleLine.slice(0, limit - 3).replace(/[\uD800-\uDBFF]$/u, "")
  return `${prefix}...`
}

export const boundedRegistryRequestPreview = (
  text: string,
  limit = 360,
): string =>
  compact(
    text
      .replace(
        /\b(password|passwd|token|secret|api[_-]?key|authorization)\b(\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/giu,
        "$1$2[redacted]",
      )
      .replace(/\bBearer\s+[^\s,;]+/giu, "Bearer [redacted]")
      .replace(
        /-----BEGIN [^-\n]+-----[\s\S]*?-----END [^-\n]+-----/gu,
        "[redacted private material]",
      )
      .replace(/[\u0000-\u001f\u007f]/gu, " "),
    Math.max(16, Math.min(2_000, Math.floor(limit))),
  )

const ownerLabel: (lease: Lease, currentAgentId: string) => string = (
  lease,
  currentAgentId,
) => (lease.owner.id === currentAgentId ? "you" : compact(lease.owner.id, 18))

const runtimeLabel = (identity: AgentIdentity): string => {
  const versions = Object.entries(identity.runtimeVersions ?? {})
  return versions.length > 0
    ? versions
        .map(([component, version]) => `${component}@${version}`)
        .join(",")
    : "runtime:unknown"
}

const openRequests = (
  requests: readonly RegistryRequest[],
  lease: Lease,
): RegistryRequest[] =>
  requests.filter(
    request =>
      request.project === lease.project &&
      request.role === lease.role &&
      (request.status === "queued" || request.status === "claimed"),
  )

const formatAge = (milliseconds: number): string => {
  const seconds = Math.max(0, Math.floor(milliseconds / 1_000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return `${hours}h${String(minutes % 60).padStart(2, "0")}m`
}

const configGeneration = (identity: AgentIdentity): string | undefined =>
  identity.runtimeVersions?.["config-generation"]

const driftedAgents = (
  snapshot: RegistrySnapshot,
  currentAgentId: string,
): number => {
  const current = snapshot.agents?.find(
    ({ identity }) => identity.id === currentAgentId,
  )?.identity
  const generation = current ? configGeneration(current) : undefined
  if (!generation) return 0
  return (snapshot.agents ?? []).filter(
    ({ identity }) =>
      identity.id !== currentAgentId &&
      configGeneration(identity) !== undefined &&
      configGeneration(identity) !== generation,
  ).length
}

export type RequestDeliveryStatus = "queued" | "received" | "acknowledged"

export const requestDeliveryStatus: (
  request: RegistryRequest,
) => RequestDeliveryStatus = request =>
  request.status === "claimed" ||
  request.status === "completed" ||
  request.status === "failed"
    ? "acknowledged"
    : request.recipientReceivedAt !== undefined
      ? "received"
      : "queued"

export const requestNotificationText: (
  request: RegistryRequest,
) => string = request =>
  `Registry request ${request.id} was received for ${request.project}/${request.role}. Use agent_registry requests with requestId=${request.id} to inspect its full untrusted request data before adding it to todos or claiming it.`

export interface RequestNotificationDetails {
  readonly kind: "request-receipt"
  readonly requestId: string
  readonly sender: string
  readonly senderProject?: string
  readonly target: string
  readonly preview: string
  readonly olderQueued: number
}

export const requestNotificationDetails = (
  request: RegistryRequest,
  olderQueued: number,
): RequestNotificationDetails => ({
  kind: "request-receipt",
  requestId: request.id,
  sender: request.requesterLabel ?? compact(request.requesterId, 40),
  ...(request.requesterCwd
    ? { senderProject: basename(request.requesterCwd) }
    : {}),
  target: `${basename(request.project) || request.project}/${request.role}`,
  preview: compact(request.text, 240),
  olderQueued: Math.max(0, Math.floor(olderQueued)),
})

export const requestNotificationDisplayText = (
  details: RequestNotificationDetails,
  expanded: boolean,
): string => {
  const senderProject = details.senderProject
    ? ` · ${details.senderProject}`
    : ""
  const backlog =
    details.olderQueued > 0 ? `\n+${details.olderQueued} older queued` : ""
  const handling = expanded
    ? `\n\nRequest ${details.requestId} · received, not claimed\nInspect full body: agent_registry requests requestId=${details.requestId}\nThen add the verified request to todos and claim it explicitly.`
    : ""
  return `${details.sender}${senderProject} → ${details.target}\n“${details.preview}”${backlog}${handling}`
}

const requestOutcomeText: (request: RegistryRequest) => string = request => {
  if (request.status === "completed" && request.summary)
    return `\nOutcome: ${request.summary}`
  if (request.status === "failed" && request.failure) {
    return `\nOutcome: ${request.failure}${request.diagnostic ? `: ${request.diagnostic}` : ""}`
  }
  return ""
}

export const registryRequestDetailText: (
  request: RegistryRequest,
) => string = request =>
  `Request ${request.id}\nSource agent: ${request.requesterLabel ?? request.requesterId}${
    request.requesterCwd ? ` · ${request.requesterCwd}` : ""
  }\nTarget: ${request.project}/${request.role}\nPriority: ${request.priority}\nStatus: ${request.status}\nDelivery: ${requestDeliveryStatus(request)}${requestOutcomeText(request)}${
    request.status === "claimed"
      ? `\nAssigned agent: ${request.agentId}\nAssigned lease: ${request.leaseId}\nRecorded assignment is not proof of current lease validity.`
      : ""
  }\n\n${request.text}`

export const registryWidgetLines: (
  snapshot: RegistrySnapshot,
  currentAgentId: string,
  now: number,
) => string[] = (snapshot, currentAgentId, now) => {
  const owned = snapshot.leases.filter(
    ({ owner }) => owner.id === currentAgentId,
  )
  if (owned.length === 0) return []
  return [
    `Agent registry: ${owned.length} role${owned.length === 1 ? "" : "s"} · /agents`,
    ...owned.map(lease => {
      const requests = openRequests(snapshot.requests, lease)
      const oldest = requests.reduce<number | undefined>(
        (current, request) =>
          current === undefined
            ? request.createdAt
            : Math.min(current, request.createdAt),
        undefined,
      )
      const seconds = Math.max(0, Math.ceil((lease.expiresAt - now) / 1_000))
      const state =
        lease.status === "suspended"
          ? `suspended:${lease.reason}`
          : lease.status
      const age =
        oldest === undefined ? "" : ` · oldest ${formatAge(now - oldest)}`
      const drift = driftedAgents(snapshot, currentAgentId)
      return `● ${basename(lease.project) || lease.project}/${lease.role} · ${lease.mode} · ${state} · inbox ${requests.length}${age} · drift ${drift} · ttl ${seconds}s`
    }),
  ]
}

// The command uses the whole snapshot, unlike the paginated registry tool.
export const registryOverviewText = (
  snapshot: RegistrySnapshot,
  currentAgentId: string,
  now: number,
): string => {
  const text = registryListText(snapshot, currentAgentId, now)
  const liveAgents = (snapshot.agents ?? []).filter(
    agent => agent.expiresAt > now,
  )
  const liveIds = new Set(liveAgents.map(agent => agent.identity.id))
  const activeLeases = snapshot.leases.filter(
    lease =>
      lease.status === "active" &&
      lease.expiresAt > now &&
      liveIds.has(lease.owner.id),
  )
  const owners = new Set(activeLeases.map(lease => lease.owner.id))
  const withoutLease = liveAgents
    .filter(agent => !owners.has(agent.identity.id))
    .map(agent => boundedRegistryLine(`◦ ${agent.label} · ${agent.cwd}`))
  const waiting = snapshot.requests
    .filter(
      request =>
        request.status === "queued" &&
        !activeLeases.some(
          lease =>
            lease.project === request.project &&
            lease.role === request.role &&
            (request.targetLeaseId === undefined ||
              request.targetLeaseId === lease.id),
        ),
    )
    .map(request =>
      boundedRegistryLine(
        `? ${request.id} · ${request.project}/${request.role}`,
      ),
    )
  return [
    text,
    ...(withoutLease.length > 0
      ? ["", "Live sessions without an active receiving role:", ...withoutLease]
      : []),
    ...(waiting.length > 0
      ? ["", "Queued requests with no live recipient:", ...waiting]
      : []),
  ].join("\n")
}

export const registryListText: (
  snapshot: RegistrySnapshot,
  currentAgentId: string,
  now: number,
  selection?: "open" | "all",
) => string = (snapshot, currentAgentId, now, selection = "open") => {
  if (
    (snapshot.agents?.length ?? 0) === 0 &&
    snapshot.leases.length === 0 &&
    snapshot.requests.length === 0
  ) {
    return "Agent registry is empty."
  }
  const agentLines = (snapshot.agents ?? []).map(agent => {
    const seconds = Math.max(0, Math.ceil((agent.expiresAt - now) / 1_000))
    const owner =
      agent.identity.id === currentAgentId
        ? "you"
        : compact(agent.identity.id, 18)
    return `◦ ${agent.label} · ${agent.cwd} · session ${owner} · ${runtimeLabel(agent.identity)} · ttl ${seconds}s`
  })
  const leaseLines = snapshot.leases.map(lease => {
    const seconds = Math.max(0, Math.ceil((lease.expiresAt - now) / 1_000))
    const state =
      lease.status === "suspended" ? `suspended:${lease.reason}` : lease.status
    return `● ${lease.project}/${lease.role} · ${lease.mode} · ${state} · owner ${ownerLabel(lease, currentAgentId)} · ${runtimeLabel(lease.owner)} · ttl ${seconds}s`
  })
  const requestLines = snapshot.requests
    .filter(
      ({ status }) =>
        selection === "all" || status === "queued" || status === "claimed",
    )
    .map(
      request =>
        `? ${request.id} · from ${request.requesterLabel ?? compact(request.requesterId, 18)}${
          request.requesterCwd ? ` (${basename(request.requesterCwd)})` : ""
        } · ${request.project}/${request.role} · ${request.priority} · ${request.status} · delivery ${requestDeliveryStatus(request)} · ${compact(request.text)}`,
    )
  return [
    ...(agentLines.length > 0 ? ["Live agents:", ...agentLines, ""] : []),
    ...leaseLines,
    ...(requestLines.length > 0
      ? [
          "",
          selection === "open" ? "Open requests:" : "Requests:",
          ...requestLines,
          "Inspect exact body: agent_registry requests requestId=<full UUID or unique prefix>.",
        ]
      : []),
  ]
    .map(boundedRegistryLine)
    .join("\n")
}

const boundedRegistryLine = (text: string): string => {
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
