import { Effect } from "effect"
import {
  normalizeAgentTools,
  type AgentRequest,
  type AgentResult,
  type AgentUsageObserver,
  type WorkflowLimits,
} from "./core.ts"

export const WORKFLOW_AUDIT_ENTRY = "classified-workflows.audit"
export const MAX_RETAINED_CHILD_OUTPUT_CHARACTERS = 2_000
const MAX_LIVE_CHILD_EVIDENCE_RECORDS = 64
export const MANAGED_RELOAD_WORKFLOW_CANCELLATION =
  "Workflow cancelled for managed Pi reload"

export interface ChildAudit {
  readonly index: number
  readonly task?: string
  readonly requestedModel?: string
  readonly tools: readonly string[]
  readonly startedAt: number
  readonly finishedAt: number
  readonly status: AgentResult["status"]
  readonly usageTokens: number
  readonly outputCharacters: number
  readonly retainedOutput?: string
  readonly reason?: string
}

export type ChildAuditEvent =
  | {
      readonly kind: "started"
      readonly index: number
      readonly task: string
      readonly requestedModel?: string
      readonly tools: readonly string[]
    }
  | {
      readonly kind: "progress"
      readonly index: number
      readonly task: string
      readonly requestedModel?: string
      readonly progress: string
    }
  | { readonly kind: "finished"; readonly audit: ChildAudit }

export interface WorkflowAudit {
  readonly id: string
  readonly label: string
  readonly status: "completed" | "failed" | "cancelled"
  readonly startedAt: number
  readonly finishedAt: number
  readonly limits: WorkflowLimits
  readonly children: readonly ChildAudit[]
  readonly outcome?: string
}

export interface WorkflowAuditState {
  readonly workflows: readonly WorkflowAudit[]
}

export interface LiveWorkflowAudit {
  readonly id: string
  readonly children: readonly ChildAudit[]
}

export const emptyWorkflowAuditState: WorkflowAuditState = { workflows: [] }

export const nextWorkflowSequence = (state: WorkflowAuditState): number =>
  state.workflows.reduce((next, { id }) => {
    const sequence = Number(id.match(/^wf-(\d+)$/)?.[1])
    return Number.isSafeInteger(sequence + 1) && sequence >= 0
      ? Math.max(next, sequence + 1)
      : next
  }, 1)

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export const appendWorkflowAudit = (
  state: WorkflowAuditState,
  audit: WorkflowAudit,
): WorkflowAuditState => ({
  workflows: [
    ...state.workflows.filter(({ id }) => id !== audit.id),
    audit,
  ].slice(-50),
})

const boundedEvidenceText = (text: string, limit: number): string =>
  text.replace(/\s+/g, " ").trim().slice(0, limit)

export const workflowAuditEvidence = (
  state: WorkflowAuditState,
  live?: LiveWorkflowAudit,
): string[] => {
  const terminalEvidence = state.workflows.slice(-8).map(workflow => {
    const children =
      workflow.children.length === 0
        ? "none"
        : workflow.children
            .map(child => {
              const reason = child.reason
                ? `:${boundedEvidenceText(child.reason, 160)}`
                : ""
              return `${child.index}:${child.status}:${child.usageTokens}t${reason}`
            })
            .join(", ")
    const outcome = workflow.outcome
      ? `; outcome=${boundedEvidenceText(workflow.outcome, 240)}`
      : ""
    return `typed workflow audit: ${workflow.id} status=${workflow.status}; children=${children}${outcome}`
  })
  if (!live) return terminalEvidence
  const children = live.children.slice(-MAX_LIVE_CHILD_EVIDENCE_RECORDS)
  const id = boundedEvidenceText(live.id, 80)
  return [
    ...terminalEvidence,
    `typed live workflow ${id}: terminalStatus=not-attested; settled=${live.children.length}; shown=${children.length}`,
    ...children.map(
      child =>
        `typed settled child ${id}#${child.index}: status=${child.status}; usageTokens=${child.usageTokens}; outputCharacters=${child.outputCharacters}`,
    ),
  ]
}

const latestWorkflowAfter = (
  state: WorkflowAuditState,
  startedAt: number,
): WorkflowAudit | undefined =>
  state.workflows
    .filter(workflow => workflow.startedAt >= startedAt)
    .sort((left, right) => right.startedAt - left.startedAt)[0]

export const latestFailedWorkflowAfter = (
  state: WorkflowAuditState,
  startedAt: number,
): WorkflowAudit | undefined => {
  const latest = latestWorkflowAfter(state, startedAt)
  return latest?.status === "failed" ? latest : undefined
}

export const latestCompletedWorkflowAfter = (
  state: WorkflowAuditState,
  startedAt: number,
): WorkflowAudit | undefined => {
  const latest = latestWorkflowAfter(state, startedAt)
  return latest?.status === "completed" ? latest : undefined
}

export const latestManagedReloadCancellationAfter = (
  state: WorkflowAuditState,
  startedAt: number,
): WorkflowAudit | undefined => {
  const latest = latestWorkflowAfter(state, startedAt)
  return latest?.status === "cancelled" &&
    latest.outcome === MANAGED_RELOAD_WORKFLOW_CANCELLATION
    ? latest
    : undefined
}

export const latestLegacyUnmarkedCancellationAfter = (
  state: WorkflowAuditState,
  startedAt: number,
): WorkflowAudit | undefined => {
  const latest = latestWorkflowAfter(state, startedAt)
  return latest?.status === "cancelled" &&
    latest.outcome === "This operation was aborted"
    ? latest
    : undefined
}

/** A reclassification candidate only: neither child settlement nor action authority is proved. */
export const terminalWorkflowFailureDisprovesOwnershipBlock = (
  reason: string,
  state: WorkflowAuditState,
): boolean => {
  if (!/\b(?:already owns?|duplicate(?:d)?|ownership)\b/i.test(reason))
    return false
  const workflowIds = new Set(
    reason.match(/\bwf-\d+\b/gi)?.map(id => id.toLowerCase()) ?? [],
  )
  if (workflowIds.size === 0) return false
  return state.workflows.some(
    workflow =>
      workflowIds.has(workflow.id.toLowerCase()) &&
      (workflow.status === "failed" ||
        workflow.status === "cancelled" ||
        workflow.children.some(child => child.status !== "completed")),
  )
}

const finiteInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0

const decodeChildAudit = (value: unknown): ChildAudit | undefined => {
  if (
    !isRecord(value) ||
    !finiteInteger(value.index) ||
    !finiteInteger(value.startedAt) ||
    !finiteInteger(value.finishedAt)
  )
    return undefined
  if (
    !Array.isArray(value.tools) ||
    !value.tools.every(tool => typeof tool === "string")
  )
    return undefined
  if (
    !finiteInteger(value.usageTokens) ||
    !finiteInteger(value.outputCharacters)
  )
    return undefined
  if (
    value.status !== "completed" &&
    value.status !== "blocked" &&
    value.status !== "failed" &&
    value.status !== "timed-out"
  )
    return undefined
  if (
    value.task !== undefined &&
    (typeof value.task !== "string" || value.task.length > 240)
  )
    return undefined
  if (
    value.requestedModel !== undefined &&
    typeof value.requestedModel !== "string"
  )
    return undefined
  if (
    value.retainedOutput !== undefined &&
    (typeof value.retainedOutput !== "string" ||
      value.retainedOutput.length > MAX_RETAINED_CHILD_OUTPUT_CHARACTERS)
  )
    return undefined
  if (value.reason !== undefined && typeof value.reason !== "string")
    return undefined
  return {
    index: value.index,
    ...(value.task ? { task: value.task } : {}),
    ...(value.requestedModel ? { requestedModel: value.requestedModel } : {}),
    tools: value.tools,
    startedAt: value.startedAt,
    finishedAt: value.finishedAt,
    status: value.status,
    usageTokens: value.usageTokens,
    outputCharacters: value.outputCharacters,
    ...(value.retainedOutput ? { retainedOutput: value.retainedOutput } : {}),
    ...(value.reason ? { reason: value.reason } : {}),
  }
}

const decodeWorkflowAudit = (value: unknown): WorkflowAudit | undefined => {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    typeof value.label !== "string"
  )
    return undefined
  if (
    value.status !== "completed" &&
    value.status !== "failed" &&
    value.status !== "cancelled"
  )
    return undefined
  if (
    !finiteInteger(value.startedAt) ||
    !finiteInteger(value.finishedAt) ||
    !isRecord(value.limits)
  )
    return undefined
  const limits = value.limits
  if (
    !finiteInteger(limits.maxAgents) ||
    !finiteInteger(limits.concurrency) ||
    !finiteInteger(limits.agentTimeoutMs) ||
    !finiteInteger(limits.workflowTimeoutMs) ||
    !finiteInteger(limits.retries) ||
    !finiteInteger(limits.tokenBudget)
  )
    return undefined
  if (!Array.isArray(value.children) || value.children.length > 256)
    return undefined
  const children = value.children.map(decodeChildAudit)
  if (children.some(child => child === undefined)) return undefined
  if (value.outcome !== undefined && typeof value.outcome !== "string")
    return undefined
  return {
    id: value.id,
    label: value.label,
    status: value.status,
    startedAt: value.startedAt,
    finishedAt: value.finishedAt,
    limits: {
      maxAgents: limits.maxAgents,
      concurrency: limits.concurrency,
      agentTimeoutMs: limits.agentTimeoutMs,
      workflowTimeoutMs: limits.workflowTimeoutMs,
      retries: limits.retries,
      tokenBudget: limits.tokenBudget,
    },
    children: children.filter(
      (child): child is ChildAudit => child !== undefined,
    ),
    ...(value.outcome ? { outcome: value.outcome } : {}),
  }
}

export const restoreWorkflowAudits = (
  entries: readonly unknown[],
): WorkflowAuditState => {
  let restored = emptyWorkflowAuditState
  for (const entry of entries) {
    if (
      !isRecord(entry) ||
      entry.type !== "custom" ||
      entry.customType !== WORKFLOW_AUDIT_ENTRY ||
      !isRecord(entry.data)
    )
      continue
    if (
      !Array.isArray(entry.data.workflows) ||
      entry.data.workflows.length > 50
    )
      continue
    const workflows = entry.data.workflows.map(decodeWorkflowAudit)
    if (workflows.some(workflow => workflow === undefined)) continue
    for (const workflow of workflows) {
      if (!workflow) continue
      const current = restored.workflows.find(({ id }) => id === workflow.id)
      if (!current || current.finishedAt < workflow.finishedAt) {
        restored = appendWorkflowAudit(restored, workflow)
      }
    }
  }
  return restored
}

const completedAgentReviewerError = (output: string): string | undefined => {
  try {
    const parsed: unknown = JSON.parse(output)
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).reviewer_error === "string"
    ) {
      const reviewerError = String(
        (parsed as Record<string, unknown>).reviewer_error,
      ).trim()
      return reviewerError || undefined
    }
  } catch {
    return undefined
  }
  return undefined
}

const completedAgentDiagnostic = (
  result: Extract<AgentResult, { status: "completed" }>,
  reviewerError: string | undefined,
): string | undefined => {
  const diagnostics = [result.diagnostic, reviewerError]
    .map(diagnostic => diagnostic?.trim())
    .filter((diagnostic): diagnostic is string => Boolean(diagnostic))
  return diagnostics.length > 0 ? diagnostics.join("; ") : undefined
}

export const auditedAgentRunner = (
  runAgent: (
    request: AgentRequest,
    signal: AbortSignal,
    tokenLimit?: number,
    onProgress?: (progress: string) => void,
    onUsage?: AgentUsageObserver,
  ) => Promise<AgentResult>,
  audits: ChildAudit[],
  sanitize: (text: string) => string,
  onEvent?: (event: ChildAuditEvent) => void,
): ((
  request: AgentRequest,
  signal: AbortSignal,
  tokenLimit: number,
  onUsage?: AgentUsageObserver,
) => Promise<AgentResult>) => {
  let nextIndex = 1
  return async (request, signal, tokenLimit, onUsage) => {
    const index = nextIndex++
    const startedAt = Date.now()
    const tools = (await Effect.runPromise(
      normalizeAgentTools(request.tools),
    )) ?? ["read", "grep", "find", "ls"]
    const task = sanitize(request.task).replace(/\s+/g, " ").slice(0, 240)
    let observerFailure: string | undefined
    const observerController = new AbortController()
    const notify = (event: ChildAuditEvent): void => {
      if (observerFailure) return
      try {
        onEvent?.(event)
      } catch (error) {
        observerFailure = `Workflow observer failed: ${error instanceof Error ? error.message : "unknown callback failure"}`
        observerController.abort()
      }
    }
    notify({
      kind: "started",
      index,
      task,
      ...(request.model ? { requestedModel: request.model } : {}),
      tools,
    })
    try {
      const result: AgentResult = observerFailure
        ? {
            status: "failed",
            output: "",
            usageTokens: 0,
            reason: observerFailure,
          }
        : await runAgent(
            request,
            AbortSignal.any([signal, observerController.signal]),
            tokenLimit,
            progress =>
              notify({
                kind: "progress",
                index,
                task,
                ...(request.model ? { requestedModel: request.model } : {}),
                progress: sanitize(progress).replace(/\s+/g, " ").slice(0, 240),
              }),
            onUsage,
          )
      const reviewerError =
        result.status === "completed"
          ? completedAgentReviewerError(result.output)
          : undefined
      const completedDiagnostic =
        result.status === "completed"
          ? completedAgentDiagnostic(result, reviewerError)
          : undefined
      const normalizedResult: AgentResult = observerFailure
        ? {
            status: "failed",
            output: "",
            usageTokens: result.usageTokens,
            reason: observerFailure,
          }
        : reviewerError
          ? {
              status:
                result.status === "completed" &&
                result.diagnostic?.includes(
                  "[classified-workflows] Child action blocked:",
                )
                  ? "blocked"
                  : "failed",
              output: "",
              reason: completedDiagnostic ?? reviewerError,
              usageTokens: result.usageTokens,
            }
          : result
      const audit: ChildAudit = {
        index,
        ...(task ? { task } : {}),
        ...(request.model ? { requestedModel: request.model } : {}),
        tools,
        startedAt,
        finishedAt: Date.now(),
        status: normalizedResult.status,
        usageTokens: normalizedResult.usageTokens,
        outputCharacters: result.output.length,
        ...(result.output
          ? {
              retainedOutput: result.output.slice(
                0,
                MAX_RETAINED_CHILD_OUTPUT_CHARACTERS,
              ),
            }
          : {}),
        ...(normalizedResult.status === "completed"
          ? completedDiagnostic
            ? { reason: sanitize(completedDiagnostic).slice(0, 1_000) }
            : {}
          : { reason: sanitize(normalizedResult.reason).slice(0, 1_000) }),
      }
      notify({ kind: "finished", audit })
      if (observerFailure) {
        audits.push({ ...audit, status: "failed", reason: observerFailure })
        return {
          status: "failed",
          output: "",
          usageTokens: result.usageTokens,
          reason: observerFailure,
        }
      }
      audits.push(audit)
      return normalizedResult
    } catch (error) {
      const audit: ChildAudit = {
        index,
        ...(task ? { task } : {}),
        ...(request.model ? { requestedModel: request.model } : {}),
        tools,
        startedAt,
        finishedAt: Date.now(),
        status: "failed",
        usageTokens: 0,
        outputCharacters: 0,
        reason: sanitize(
          observerFailure ??
            (error instanceof Error ? error.message : "Agent failed"),
        ).slice(0, 1_000),
      }
      audits.push(audit)
      notify({ kind: "finished", audit })
      if (observerFailure)
        return {
          status: "failed",
          output: "",
          usageTokens: 0,
          reason: observerFailure,
        }
      return Effect.runPromise(Effect.fail(error))
    }
  }
}
