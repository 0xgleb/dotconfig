import type { Lease } from "./registry.ts"

export const selectBridgeWorkerLease = (
  leases: readonly Lease[],
  liveAgentIds: ReadonlySet<string>,
  agentId: string,
  now: number,
): Lease | undefined => {
  const matches = bridgeWorkerLeases(leases, liveAgentIds, now).filter(
    lease => lease.owner.id === agentId,
  )
  return matches.length === 1 ? matches[0] : undefined
}

export const bridgeWorkerLeases = (
  leases: readonly Lease[],
  liveAgentIds: ReadonlySet<string>,
  now: number,
): readonly Lease[] =>
  leases.filter(
    lease =>
      lease.role !== "manager" &&
      lease.status === "active" &&
      lease.expiresAt > now &&
      liveAgentIds.has(lease.owner.id),
  )
