import { realpathSync } from "node:fs"
import { decisionDetails } from "./decision-audit.ts"
import { isAbsolute, resolve } from "node:path"
import { fileURLToPath } from "node:url"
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
  /** Origin and attempt metadata, absent for adapter-only failures. */
  readonly audit?: string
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
    input: Omit<ApprovalInput, "command"> & NativeAction,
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

type NativeAction =
  | { toolName: "agy_tool"; input: Record<string, unknown> }
  | { toolName: "bash"; input: { command: string } }
  | { toolName: "read"; input: { path: string } }
  | { toolName: "write"; input: { path: string; content: string } }
  | {
      toolName: "edit"
      input: { path: string; edits: { oldText: string; newText: string }[] }
    }

const canonicalRead = (path: string) => {
  const target = Effect.runSync(
    Effect.either(Effect.try(() => realpathSync.native(path))),
  )
  return Either.isRight(target) ? target.right : undefined
}

const matchesReadTarget = (candidate: unknown, path: string, cwd: string) => {
  if (
    typeof candidate !== "string" ||
    !candidate.trim() ||
    candidate.includes("\0")
  )
    return false
  if (candidate.startsWith("file:///")) {
    const decoded = Effect.runSync(
      Effect.either(Effect.try(() => fileURLToPath(candidate))),
    )
    return Either.isRight(decoded) && decoded.right === path
  }
  if (/^[a-z]+:/i.test(candidate)) return false
  const absolute = isAbsolute(candidate) ? candidate : `${cwd}/${candidate}`
  const actual = canonicalRead(absolute)
  return actual !== undefined
    ? actual === canonicalRead(path)
    : !isAbsolute(candidate) &&
        resolve(cwd, candidate) === path &&
        canonicalRead(path) === undefined
}

const fileAction = (file: unknown, cwd: string): NativeAction | undefined => {
  if (!isRecord(file) || (file.kind !== "read" && file.kind !== "edit"))
    return undefined
  const raw = file.rawInput === undefined ? {} : file.rawInput
  if (
    !isRecord(raw) ||
    ["command", "CommandLine", "cmd", "commandLine", "command_line"].some(
      key => key in raw,
    )
  )
    return undefined
  const paths: unknown[] = []
  if (file.trackedPath !== undefined) paths.push(file.trackedPath)
  for (const key of [
    "Path",
    "path",
    "TargetFile",
    "AbsolutePath",
    "absolute_path",
    "file_path",
    "uri",
  ]) {
    if (key in raw) paths.push(raw[key])
  }
  if (file.locations !== undefined) {
    if (!Array.isArray(file.locations)) return undefined
    for (const location of file.locations) {
      if (!isRecord(location)) return undefined
      paths.push(location.path)
    }
  }
  const content = file.content === undefined ? [] : file.content
  if (!Array.isArray(content)) return undefined
  for (const diff of content) {
    if (!isRecord(diff) || diff.type !== "diff" || file.kind !== "edit")
      return undefined
    paths.push(diff.path)
  }
  const path = paths
    .map(parseTrustedAbsolutePath)
    .find(value => value !== undefined)
  if (
    !path ||
    path.includes("\0") ||
    paths.some(
      candidate =>
        candidate !== path && !matchesReadTarget(candidate, path, cwd),
    )
  )
    return undefined
  if (file.kind === "read")
    return { toolName: "read", input: { path: canonicalRead(path) ?? path } }
  const diff: unknown = content[0]
  if (
    content.length === 1 &&
    isRecord(diff) &&
    diff.oldText === null &&
    typeof diff.newText === "string"
  )
    return { toolName: "write", input: { path, content: diff.newText } }
  const chunks = content.length ? content : (raw.ReplacementChunks ?? [raw])
  if (!Array.isArray(chunks) || !chunks.length) return undefined
  const edits: { oldText: string; newText: string }[] = []
  for (const chunk of chunks) {
    if (!isRecord(chunk)) return undefined
    const oldText = content.length ? chunk.oldText : chunk.TargetContent
    const newText = content.length ? chunk.newText : chunk.ReplacementContent
    if (
      typeof oldText !== "string" ||
      typeof newText !== "string" ||
      edits.some(edit => edit.oldText === oldText)
    )
      return undefined
    edits.push({ oldText, newText })
  }
  return { toolName: "edit", input: { path, edits } }
}

const decodeAction = (value: unknown) => {
  if (!isRecord(value)) return undefined
  if ("native" in value) {
    const { native } = value
    const sessionId = parseAcpSessionId(value.sessionId)
    const toolCallId = parseAcpToolCallId(value.toolCallId)
    const cwd = parseTrustedAbsolutePath(value.cwd)
    if (
      !sessionId ||
      !toolCallId ||
      !cwd ||
      "command" in value ||
      "file" in value ||
      !isRecord(native) ||
      native.toolCallId !== toolCallId ||
      typeof native.kind !== "string" ||
      !native.kind.trim() ||
      ["execute", "read", "edit"].includes(native.kind) ||
      !nonEmptyString(native.title) ||
      !isRecord(native.rawInput) ||
      !Object.keys(native.rawInput).length
    )
      return undefined
    return {
      sessionId,
      toolCallId,
      cwd,
      toolName: "agy_tool" as const,
      input: native,
    }
  }
  if ("file" in value) {
    if ("command" in value) return undefined
    const sessionId = parseAcpSessionId(value.sessionId)
    const toolCallId = parseAcpToolCallId(value.toolCallId)
    const cwd = parseTrustedAbsolutePath(value.cwd)
    const action = cwd && fileAction(value.file, cwd)
    return sessionId && toolCallId && cwd && action
      ? { sessionId, toolCallId, cwd, ...action }
      : undefined
  }
  const shell = decodeApprovalInput(value)
  return shell
    ? { ...shell, toolName: "bash" as const, input: { command: shell.command } }
    : undefined
}

// Preserve unfamiliar ACP payloads for policy review, never as implicit grants.
const rawAction = (value: unknown) => {
  if (!isRecord(value) || "command" in value) return undefined
  const sessionId = parseAcpSessionId(value.sessionId)
  const toolCallId = parseAcpToolCallId(value.toolCallId)
  const cwd = parseTrustedAbsolutePath(value.cwd)
  const calls = [value.file, value.native, value.raw].filter(
    call => call !== undefined,
  )
  const call = calls[0]
  if (
    !sessionId ||
    !toolCallId ||
    !cwd ||
    calls.length !== 1 ||
    !isRecord(call) ||
    call.toolCallId !== toolCallId
  )
    return undefined
  return {
    sessionId,
    toolCallId,
    cwd,
    toolName: "agy_tool" as const,
    input: call,
  }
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
      ? {
          verdict: "allow",
          reply,
          reason: decision.reason,
          audit: decisionDetails(decision) ?? decision.source,
        }
      : {
          verdict: "ask",
          reply: undefined,
          reason: "ACP request did not offer an allow_once option.",
        }
  }

  return {
    verdict: "deny",
    reply: mapApprovalVerdictToAcpReply("deny", options),
    audit: decisionDetails(decision) ?? decision.source,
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
      reason: "Malformed ACP permission options; no classifier request sent.",
    }
  }

  if (request.hasHumanWarning || hasOptionWarning(options)) {
    return {
      verdict: "ask",
      reply: undefined,
      reason: "Approval request carries a warning requiring human review.",
    }
  }

  const decoded = decodeAction(request.input)
  const input = decoded ?? rawAction(request.input)
  if (!input) {
    return {
      verdict: "ask",
      reply: undefined,
      reason:
        "Missing or invalid structured approval context; no classifier request sent.",
    }
  }

  const deterministic = deterministicDecision({
    boundary: "action",
    toolName: input.toolName,
    input: input.input,
    cwd: input.cwd,
    ...(deps.agentArtifacts === undefined
      ? {}
      : { agentArtifacts: deps.agentArtifacts }),
  })
  if (deterministic && (decoded || deterministic.verdict !== "allow"))
    return outcomeFromDecision(deterministic, options)

  const semantic = await Effect.runPromise(
    Effect.either(
      Effect.tryPromise({
        try: () => deps.classifySemantic(input),
        catch: () => "Semantic classifier failed before returning a verdict.",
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
      reason: "Semantic classifier returned no verdict.",
    }
  }

  return outcomeFromDecision(semantic.right, options)
}
