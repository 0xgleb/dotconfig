import type { AgentRole } from "./agent-role.ts"

export const REGISTRY_INTENT_REQUEST_EVENT = "pi:registry-intent-request"
export const REGISTRY_IDENTITY_REQUEST_EVENT = "pi:registry-identity-request"
export type RegistryIntentReporter = (intent: string) => void

export interface RegistryIntentRequest {
  readonly agentId: string
  readonly report: RegistryIntentReporter
}

export interface RegistryRoleIdentity {
  readonly role: AgentRole
  readonly mode: "task" | "operational"
}

export interface RegistryIdentityRequest {
  readonly agentId: string
  readonly report: (identity: RegistryRoleIdentity) => void
}
