import type { Lease, RegisteredAgent } from "./registry.ts"

export const TARGETED_RECEIPT_CAPABILITY = "agent-registry-targeted-receipts"
export const TARGETED_RECEIPT_VERSION = "1"

export const targetedReceiptWorkerIds = (
  agents: readonly RegisteredAgent[],
): ReadonlySet<string> =>
  new Set(
    agents
      .filter(
        agent =>
          agent.identity.runtimeVersions?.[TARGETED_RECEIPT_CAPABILITY] ===
          TARGETED_RECEIPT_VERSION,
      )
      .map(agent => agent.identity.id),
  )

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
