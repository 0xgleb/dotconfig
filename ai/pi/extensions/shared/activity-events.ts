export const ACTIVITY_PHASE_EVENT = "pi:activity-phase"

export interface ClassifierActivityEvent {
  /** Whether work at this classifier boundary is starting or ending. */
  readonly active: boolean
  /** Boundary being classified. */
  readonly boundary: "action" | "tool-result" | "spawn" | "return"
  /** Display label for the operation being classified. */
  readonly subject: string
}

export const isClassifierActivityEvent = (
  value: unknown,
): value is ClassifierActivityEvent =>
  typeof value === "object" &&
  value !== null &&
  "active" in value &&
  typeof value.active === "boolean" &&
  "boundary" in value &&
  (value.boundary === "action" ||
    value.boundary === "tool-result" ||
    value.boundary === "spawn" ||
    value.boundary === "return") &&
  "subject" in value &&
  typeof value.subject === "string"
