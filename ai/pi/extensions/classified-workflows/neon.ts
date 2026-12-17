import { mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AgentResult } from "./core.ts"

const model = "gemini-4-neon"
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

interface Handlers {
  onSessionUpdate(message: unknown): void
  onRequestPermission(): Promise<unknown>
  onElicitationCreate(): Promise<unknown>
}

interface Connection {
  ensureInitialized(signal?: AbortSignal): Promise<unknown>
  request(
    method: string,
    params: Record<string, unknown>,
    options: { signal: AbortSignal },
  ): Promise<unknown>
  notify(method: string, params: Record<string, unknown>): void
  dispose(): Promise<void>
}

const connect = async (handlers: Handlers): Promise<Connection | undefined> => {
  const root = join(
    homedir(),
    ".pi/agent/packages/pi-antigravity-thin-client/src",
  )
  const load = (file: string) => import(pathToFileURL(join(root, file)).href)
  const client = await load("acp/process-manager.ts")
  if (client.CLIENT_INFO_VERSION !== "0.6.0") return undefined
  const { DEFAULT_BRIDGE_CONFIG: defaults } = await load("config.ts")
  const { resolveAgyBinary } = await load("acp/binary-resolver.ts")
  const binary = resolveAgyBinary({ configuredBin: "/opt/homebrew/bin/agy" })
  if (binary?.binPath !== "/opt/homebrew/bin/agy") return undefined
  return new client.AcpClientConnection(
    binary,
    {
      disableBuiltinTools: true,
      excludeDefaultComponents: true,
      inheritCustomizations: false,
      inheritMcp: false,
      mountedPluginPaths: [],
      includeDefaultCustomizations: false,
      processPerSession: false,
      sandbox: true,
      geminiDir: defaults.geminiDir,
      appDataDirName: defaults.appDataDirName,
    },
    handlers,
  )
}

const selection = (response: unknown) =>
  record(response) && Array.isArray(response.configOptions)
    ? response.configOptions
        .filter(record)
        .find(option => option.id === "model" || option.category === "model")
    : undefined

export const runNeon = async (
  brief: string,
  signal: AbortSignal,
  open: typeof connect = connect,
): Promise<AgentResult> => {
  let sessionId: string | undefined
  let connection: Connection | undefined
  let workspace: string | undefined
  let failure: string | undefined
  let usageTokens = 0
  const chunks: string[] = []
  const blocked = (reason: string): AgentResult => ({
    status: "blocked",
    reason,
    output: "",
    usageTokens,
  })
  const cancel = () => {
    if (sessionId) connection?.notify("session/cancel", { sessionId })
  }
  const deny = () => {
    failure = "Neon attempted a tool or interactive request"
    cancel()
  }
  const handlers: Handlers = {
    onRequestPermission: async () => {
      deny()
      return { outcome: { outcome: "cancelled" } }
    },
    onElicitationCreate: async () => {
      deny()
      return { action: "decline" }
    },
    onSessionUpdate: message => {
      if (
        !record(message) ||
        !record(message.update) ||
        message.sessionId !== sessionId
      ) {
        failure = "Unexpected ACP session update"
        return
      }
      const update = message.update
      if (
        update.sessionUpdate === "tool_call" ||
        update.sessionUpdate === "tool_call_update"
      )
        deny()
      if (
        update.sessionUpdate === "config_option_update" &&
        selection(update)?.currentValue !== model
      )
        failure = "Neon model changed"
      if (update.sessionUpdate === "agent_message_chunk") {
        if (
          !record(update.content) ||
          update.content.type !== "text" ||
          typeof update.content.text !== "string"
        )
          failure = "Unsupported Neon content"
        else chunks.push(update.content.text)
      }
    },
  }
  try {
    if (signal.aborted) return blocked("AGY cancelled")
    workspace = await mkdtemp(join(tmpdir(), "pi-neon-"))
    connection = await open(handlers).catch(() => undefined)
    if (!connection) return blocked("Pinned AGY client or binary unavailable")
    signal.addEventListener("abort", cancel, { once: true })
    await connection.ensureInitialized(signal)
    const created = await connection.request(
      "session/new",
      { cwd: workspace, mcpServers: [] },
      { signal },
    )
    if (
      !record(created) ||
      typeof created.sessionId !== "string" ||
      !created.sessionId.trim()
    )
      return blocked("Invalid AGY session")
    sessionId = created.sessionId
    const option = selection(created)
    if (!option || typeof option.id !== "string")
      return blocked("Neon model selection unavailable")
    const selected =
      option.currentValue === model
        ? created
        : await connection.request(
            "session/set_config_option",
            { sessionId, configId: option.id, value: model },
            { signal },
          )
    if (selection(selected)?.currentValue !== model)
      return blocked("Neon model identity not confirmed")
    if (failure || signal.aborted) return blocked(failure ?? "AGY cancelled")
    const response = await connection.request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: brief }] },
      { signal },
    )
    if (record(response) && record(response.usage)) {
      const total = response.usage.totalTokens
      if (
        typeof total === "number" &&
        Number.isSafeInteger(total) &&
        total >= 0
      )
        usageTokens = total
    }
    if (failure || signal.aborted) return blocked(failure ?? "AGY cancelled")
    const output = chunks.join("")
    if (
      !record(response) ||
      response.stopReason !== "end_turn" ||
      !output.trim()
    )
      return blocked("Incomplete Neon response")
    return {
      status: "completed",
      output,
      usageTokens,
      ...(usageTokens === 0
        ? {
            diagnostic:
              "AGY reported no positive token total; no Pi tokens charged",
          }
        : {}),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : ""
    if (signal.aborted) return blocked("AGY cancelled")
    if (/quota|resource.exhausted|429/i.test(message))
      return blocked("AGY quota exhausted")
    if (/auth|subscription|sign.in|login/i.test(message))
      return blocked("AGY subscription unavailable")
    return {
      status: /timed out/i.test(message) ? "timed-out" : "failed",
      reason: failure ?? "AGY ACP request failed",
      output: "",
      usageTokens,
    }
  } finally {
    signal.removeEventListener("abort", cancel)
    try {
      await connection?.dispose()
    } finally {
      if (workspace) await rm(workspace, { recursive: true, force: true })
    }
  }
}
