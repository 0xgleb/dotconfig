import { isAbsolute } from "node:path"
import { Effect, Either } from "effect"
import { deterministicDecision, type Decision } from "./core.ts"

export const ACP_APPROVAL_REQUEST_EVENT = "pi:acp-shell-approval.v1"

export interface ApprovalInput {
  /** ACP session identifier bound to this approval request. */
  readonly sessionId: string
  /** ACP tool call identifier bound to this approval request. */
  readonly toolCallId: string
  /** Exact shell command to classify rather than a display label. */
  readonly command: string
  /** Trusted absolute execution directory for the shell command. */
  readonly cwd: string
}

export type ApprovalVerdict = "allow" | "deny" | "ask"

export interface AcpPermissionOption {
  /** Exact option identifier offered by the ACP server. */
  readonly optionId: string
  /** ACP option kind such as allow_once, allow_always, or reject_once. */
  readonly kind?: string | undefined
  /** Optional security warning text attached to the offered option. */
  readonly warning?: string | undefined
}

export type AcpReply =
  | {
      readonly outcome: {
        readonly outcome: "selected"
        readonly optionId: string
      }
    }
  | { readonly outcome: { readonly outcome: "cancelled" } }

export interface AcpApprovalOutcome {
  /** Final verdict from the shared classifier boundary. */
  readonly verdict: ApprovalVerdict
  /** Concrete ACP reply for allow/deny; undefined for ask (open approval UI). */
  readonly reply: AcpReply | undefined
  /** Diagnostic reason explaining the verdict. */
  readonly reason: string
}

export interface AcpApprovalRequest {
  /** Raw structured approval input from the ACP adapter. */
  readonly input: unknown
  /** Offered ACP permission options for this bound request. */
  readonly options?: readonly AcpPermissionOption[] | undefined
  /** True when the request is a genuine user question rather than a shell approval. */
  readonly isUserInput?: boolean | undefined
  /** True when the adapter detected a warning requiring human review. */
  readonly hasHumanWarning?: boolean | undefined
  /** Optional abort signal bound to the pending ACP request. */
  readonly signal?: AbortSignal | undefined
}

export interface AcpApprovalRequestEvent extends AcpApprovalRequest {
  /** Callback accepting the asynchronous approval decision. */
  readonly respond: (decision: Promise<AcpApprovalOutcome>) => void
}

export interface AcpApprovalDependencies {
  /** Known agent-created scratch artifact paths for deterministic cleanup checks. */
  readonly agentArtifacts?: readonly string[] | undefined
  /** Semantic action classifier invoked when deterministic rules defer. */
  readonly classifySemantic: (
    input: ApprovalInput,
  ) => Promise<Decision | undefined>
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value : undefined

export const decodeApprovalInput = (
  value: unknown,
): ApprovalInput | undefined => {
  if (!isRecord(value)) return undefined
  const sessionId = nonEmptyString(value.sessionId)
  const toolCallId = nonEmptyString(value.toolCallId)
  const command = nonEmptyString(value.command)
  const cwd = nonEmptyString(value.cwd)
  if (!sessionId || !toolCallId || !command || !cwd || !isAbsolute(cwd))
    return undefined
  return { sessionId, toolCallId, command, cwd }
}

const findOfferedOptionId = (
  options: readonly AcpPermissionOption[] | undefined,
  kind: "allow_once" | "reject_once",
): string | undefined =>
  options?.find(
    option =>
      option.kind === kind &&
      typeof option.optionId === "string" &&
      option.optionId.trim().length > 0,
  )?.optionId

export const mapApprovalVerdictToAcpReply = (
  verdict: ApprovalVerdict,
  options: readonly AcpPermissionOption[] | undefined,
): AcpReply | undefined => {
  if (verdict === "ask") return undefined
  if (verdict === "allow") {
    const allowOnceId = findOfferedOptionId(options, "allow_once")
    return allowOnceId
      ? { outcome: { outcome: "selected", optionId: allowOnceId } }
      : undefined
  }
  const rejectOnceId = findOfferedOptionId(options, "reject_once")
  return rejectOnceId
    ? { outcome: { outcome: "selected", optionId: rejectOnceId } }
    : { outcome: { outcome: "cancelled" } }
}

const hasOptionWarning = (
  options: readonly AcpPermissionOption[] | undefined,
): boolean =>
  options?.some(
    option =>
      typeof option.warning === "string" && option.warning.trim().length > 0,
  ) === true

const outcomeFromDecision = (
  decision: Decision,
  options: readonly AcpPermissionOption[] | undefined,
): AcpApprovalOutcome => {
  if (decision.verdict === "allow") {
    const reply = mapApprovalVerdictToAcpReply("allow", options)
    return reply
      ? { verdict: "allow", reply, reason: decision.reason }
      : {
          verdict: "ask",
          reply: undefined,
          reason:
            "ACP request did not offer an allow_once option; falling back to approval prompt.",
        }
  }
  return {
    verdict: "deny",
    reply: mapApprovalVerdictToAcpReply("deny", options),
    reason: decision.reason,
  }
}

export const evaluateAcpShellApproval = async (
  request: AcpApprovalRequest,
  deps: AcpApprovalDependencies,
): Promise<AcpApprovalOutcome> => {
  if (request.signal?.aborted) {
    return {
      verdict: "deny",
      reply: { outcome: { outcome: "cancelled" } },
      reason: "ACP approval request was cancelled.",
    }
  }
  if (request.isUserInput) {
    return {
      verdict: "ask",
      reply: undefined,
      reason: "Genuine user questions keep the interactive prompt.",
    }
  }
  if (request.hasHumanWarning || hasOptionWarning(request.options)) {
    return {
      verdict: "ask",
      reply: undefined,
      reason: "Approval request carries a warning requiring human review.",
    }
  }
  const input = decodeApprovalInput(request.input)
  if (!input) {
    return {
      verdict: "ask",
      reply: undefined,
      reason:
        "Missing or invalid structured shell approval context; opening approval prompt.",
    }
  }
  const deterministic = deterministicDecision({
    boundary: "action",
    toolName: "bash",
    input: { command: input.command },
    cwd: input.cwd,
    agentArtifacts: deps.agentArtifacts,
  })
  if (deterministic) return outcomeFromDecision(deterministic, request.options)

  const semantic = await Effect.runPromise(
    Effect.either(
      Effect.tryPromise({
        try: () => deps.classifySemantic(input),
        catch: () => "Semantic classifier failed; falling back to prompt.",
      }),
    ),
  )
  if (request.signal?.aborted) {
    return {
      verdict: "deny",
      reply: { outcome: { outcome: "cancelled" } },
      reason: "ACP approval request was cancelled during classification.",
    }
  }
  if (Either.isLeft(semantic)) {
    return { verdict: "ask", reply: undefined, reason: semantic.left }
  }
  if (!semantic.right) {
    return {
      verdict: "ask",
      reply: undefined,
      reason: "Semantic classifier returned no verdict; opening prompt.",
    }
  }
  return outcomeFromDecision(semantic.right, request.options)
}
