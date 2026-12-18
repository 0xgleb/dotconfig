export interface NormalizedMirrorToolCall {
  readonly toolName: string
  readonly input: Record<string, unknown>
  readonly mirrored: boolean
}

const MIRROR_TOOL_NAMES: Readonly<Record<string, string>> = {
  agy_read: "read",
  agy_search: "grep",
  agy_edit: "edit",
  agy_write: "write",
  agy_bash: "bash",
}

const MIRROR_COMMAND_KEYS = [
  "command",
  "CommandLine",
  "commandLine",
  "command_line",
  "cmd",
] as const

const MIRROR_PATH_KEYS = [
  "path",
  "file_path",
  "Path",
  "TargetFile",
  "AbsolutePath",
  "absolute_path",
  "SearchPath",
  "DirectoryPath",
] as const

const firstStringField = (
  input: Record<string, unknown>,
  keys: readonly string[],
): string | undefined => {
  for (const key of keys) {
    const value = input[key]
    if (typeof value === "string" && value.length > 0) return value
  }
  return undefined
}

export const normalizeMirrorToolCall = (
  toolName: string,
  input: Record<string, unknown>,
): NormalizedMirrorToolCall => {
  const mapped = MIRROR_TOOL_NAMES[toolName]
  if (!mapped) return { toolName, input, mirrored: false }

  if (mapped === "bash") {
    if (typeof input.command === "string") {
      return { toolName: mapped, input, mirrored: true }
    }
    const command = firstStringField(input, MIRROR_COMMAND_KEYS)
    return {
      toolName: mapped,
      input: command === undefined ? input : { ...input, command },
      mirrored: true,
    }
  }

  if (typeof input.path === "string" || typeof input.file_path === "string") {
    return { toolName: mapped, input, mirrored: true }
  }
  const path = firstStringField(input, MIRROR_PATH_KEYS)
  return {
    toolName: mapped,
    input: path === undefined ? input : { ...input, path },
    mirrored: true,
  }
}

export interface AcpDecisionCorrelation {
  record(toolCallId: string): void
  consume(toolCallId: string): boolean
  clear(): void
}

export const createAcpDecisionCorrelation = (
  maxEntries = 512,
): AcpDecisionCorrelation => {
  const seen = new Set<string>()
  const limit = Math.max(1, maxEntries)
  return {
    record(toolCallId: string): void {
      const normalized = toolCallId.trim()
      if (!normalized) return
      seen.delete(normalized)
      seen.add(normalized)
      while (seen.size > limit) {
        const oldest = seen.values().next().value
        if (oldest === undefined) break
        seen.delete(oldest)
      }
    },
    consume(toolCallId: string): boolean {
      const normalized = toolCallId.trim()
      if (!normalized || !seen.has(normalized)) return false
      seen.delete(normalized)
      return true
    },
    clear(): void {
      seen.clear()
    },
  }
}

export const extractAcpToolCallId = (input: unknown): string | undefined => {
  if (typeof input !== "object" || input === null) return undefined
  const value = (input as Readonly<Record<string, unknown>>).toolCallId
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined
}
