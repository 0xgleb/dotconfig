import { isAbsolute } from "node:path"
import { Effect, Either } from "effect"
import { deterministicDecision, type Decision } from "./core.ts"

export const ACP_APPROVAL_REQUEST_EVENT = "pi:acp-shell-approval.v1"

declare const AcpSessionIdBrand: unique symbol
declare const AcpToolCallIdBrand: unique symbol
declare const ShellCommandBrand: unique symbol
declare const TrustedAbsolutePathBrand: unique symbol
declare const AcpOptionIdBrand: unique symbol

export type AcpSessionId = string & {
  readonly [AcpSessionIdBrand]: "AcpSessionId"
}

export type AcpToolCallId = string & {
  readonly [AcpToolCallIdBrand]: "AcpToolCallId"
}

export type ShellCommand = string & {
  readonly [ShellCommandBrand]: "ShellCommand"
}

export type TrustedAbsolutePath = string & {
  readonly [TrustedAbsolutePathBrand]: "TrustedAbsolutePath"
}

export type AcpOptionId = string & {
  readonly [AcpOptionIdBrand]: "AcpOptionId"
}

export interface ApprovalInput {
  /** ACP session identifier bound to this approval request. */
  readonly sessionId: AcpSessionId
  /** ACP tool call identifier bound to this approval request. */
  readonly toolCallId: AcpToolCallId
  /** Exact shell command to classify rather than a display label. */
  readonly command: ShellCommand
  /** Trusted absolute execution directory for the shell command. */
  readonly cwd: TrustedAbsolutePath
}

export type ApprovalVerdict = "allow" | "deny" | "ask"

export interface AcpPermissionOption {
  /** Exact option identifier offered by the ACP server. */
  readonly optionId: AcpOptionId
  /** ACP option kind such as allow_once, allow_always, or reject_once. */
  readonly kind?: string | undefined
  /** Optional security warning text attached to the offered option. */
  readonly warning?: string | undefined
}

export interface RawAcpPermissionOption {
  /** Raw wire option identifier offered by the ACP server. */
  readonly optionId: unknown
  /** Raw wire option kind such as allow_once, allow_always, or reject_once. */
  readonly kind?: unknown
  /** Raw wire security warning text attached to the offered option. */
  readonly warning?: unknown
}

export type AcpReply =
  | {
      readonly outcome: {
        readonly outcome: "selected"
        readonly optionId: AcpOptionId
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
  readonly options?: readonly RawAcpPermissionOption[] | undefined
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

export const parseAcpSessionId = (value: unknown): AcpSessionId | undefined => {
  const parsed = nonEmptyString(value)
  return parsed ? (parsed as AcpSessionId) : undefined
}

export const parseAcpToolCallId = (
  value: unknown,
): AcpToolCallId | undefined => {
  const parsed = nonEmptyString(value)
  return parsed ? (parsed as AcpToolCallId) : undefined
}

export const parseShellCommand = (value: unknown): ShellCommand | undefined => {
  const parsed = nonEmptyString(value)
  return parsed ? (parsed as ShellCommand) : undefined
}

export const parseTrustedAbsolutePath = (
  value: unknown,
): TrustedAbsolutePath | undefined => {
  const parsed = nonEmptyString(value)
  return parsed && isAbsolute(parsed)
    ? (parsed as TrustedAbsolutePath)
    : undefined
}

export const parseAcpOptionId = (value: unknown): AcpOptionId | undefined => {
  const parsed = nonEmptyString(value)
  return parsed ? (parsed as AcpOptionId) : undefined
}

export const decodeApprovalInput = (
  value: unknown,
): ApprovalInput | undefined => {
  if (!isRecord(value)) return undefined

  const sessionId = parseAcpSessionId(value.sessionId)
  const toolCallId = parseAcpToolCallId(value.toolCallId)
  const command = parseShellCommand(value.command)
  const cwd = parseTrustedAbsolutePath(value.cwd)
  if (!sessionId || !toolCallId || !command || !cwd) return undefined

  return { sessionId, toolCallId, command, cwd }
}

export const decodePermissionOptions = (
  options: unknown,
): readonly AcpPermissionOption[] | undefined => {
  if (options === undefined) return []
  if (!Array.isArray(options)) return undefined

  const decoded: AcpPermissionOption[] = []
  const seen = new Set<AcpOptionId>()

  for (const option of options) {
    if (!isRecord(option)) return undefined

    const optionId = parseAcpOptionId(option.optionId)
    if (!optionId || seen.has(optionId)) return undefined
    seen.add(optionId)

    if (option.kind !== undefined && typeof option.kind !== "string")
      return undefined
    if (option.warning !== undefined && typeof option.warning !== "string")
      return undefined

    decoded.push({
      optionId,
      ...(option.kind === undefined ? {} : { kind: option.kind }),
      ...(option.warning === undefined ? {} : { warning: option.warning }),
    })
  }

  return decoded
}

const findOfferedOptionId = (
  options: readonly AcpPermissionOption[],
  kind: "allow_once" | "reject_once",
): AcpOptionId | undefined =>
  options.find(option => option.kind === kind)?.optionId

export const mapApprovalVerdictToAcpReply = (
  verdict: ApprovalVerdict,
  options: readonly RawAcpPermissionOption[] | undefined,
): AcpReply | undefined => {
  if (verdict === "ask") return undefined

  const decoded = decodePermissionOptions(options)
  if (!decoded) return undefined

  if (verdict === "allow") {
    const allowOnceId = findOfferedOptionId(decoded, "allow_once")
    return allowOnceId
      ? { outcome: { outcome: "selected", optionId: allowOnceId } }
      : undefined
  }

  const rejectOnceId = findOfferedOptionId(decoded, "reject_once")
  return rejectOnceId
    ? { outcome: { outcome: "selected", optionId: rejectOnceId } }
    : { outcome: { outcome: "cancelled" } }
}

const hasOptionWarning = (options: readonly AcpPermissionOption[]): boolean =>
  options.some(
    option =>
      typeof option.warning === "string" && option.warning.trim().length > 0,
  )

const outcomeFromDecision = (
  decision: Decision,
  options: readonly AcpPermissionOption[],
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

  const options = decodePermissionOptions(request.options)
  if (!options) {
    return {
      verdict: "ask",
      reply: undefined,
      reason:
        "Malformed ACP permission options; falling back to approval prompt.",
    }
  }

  if (request.hasHumanWarning || hasOptionWarning(options)) {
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
    ...(deps.agentArtifacts === undefined
      ? {}
      : { agentArtifacts: deps.agentArtifacts }),
  })
  if (deterministic) return outcomeFromDecision(deterministic, options)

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

  return outcomeFromDecision(semantic.right, options)
}
