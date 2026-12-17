import { basename } from "node:path"
import type { AgentIdentity, Lease, RegistrySnapshot } from "./registry.ts"

const compact: (text: string, limit?: number) => string = (
  text,
  limit = 120,
) => {
  const singleLine = text.replace(/\s+/g, " ").trim()
  if (singleLine.length <= limit) return singleLine
  const prefix = singleLine.slice(0, limit - 3).replace(/[\uD800-\uDBFF]$/u, "")
  return `${prefix}...`
}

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
      const seconds = Math.max(0, Math.ceil((lease.expiresAt - now) / 1_000))
      const state =
        lease.status === "suspended"
          ? `suspended:${lease.reason}`
          : lease.status
      const drift = driftedAgents(snapshot, currentAgentId)
      return `● ${basename(lease.project) || lease.project}/${lease.role} · ${lease.mode} · ${state} · drift ${drift} · ttl ${seconds}s`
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
  return [
    text,
    ...(withoutLease.length > 0
      ? ["", "Live sessions without an active role:", ...withoutLease]
      : []),
  ].join("\n")
}

export const registryListText: (
  snapshot: RegistrySnapshot,
  currentAgentId: string,
  now: number,
) => string = (snapshot, currentAgentId, now) => {
  if ((snapshot.agents?.length ?? 0) === 0 && snapshot.leases.length === 0) {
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
  return [
    ...(agentLines.length > 0 ? ["Live agents:", ...agentLines, ""] : []),
    ...leaseLines,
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
