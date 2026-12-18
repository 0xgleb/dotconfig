import { mkdtemp, rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { AgentResult } from "./core.ts"

interface Events {
  onSessionUpdate(message: unknown): void
  onRequestPermission(): Promise<unknown>
  onElicitationCreate(): Promise<unknown>
}

interface Client {
  ensureInitialized(signal: AbortSignal): Promise<unknown>
  request(
    method: string,
    params: Record<string, unknown>,
    options: { signal: AbortSignal },
  ): Promise<unknown>
  notify(method: string, params: Record<string, unknown>): void
  dispose(): Promise<void>
}

type Open = (events: Events) => Promise<Client | undefined>

const connect: Open = async events => {
  const root = join(
    homedir(),
    ".pi/agent/packages/pi-antigravity-thin-client/src",
  )
  const load = (name: string) => import(pathToFileURL(join(root, name)).href)
  const client = await load("acp/process-manager.ts")
  if (client.CLIENT_INFO_VERSION !== "0.6.0") return undefined
  const { resolveAgyBinary } = await load("acp/binary-resolver.ts")
  const configuredBin = "/opt/homebrew/bin/agy"
  const binary = resolveAgyBinary({ configuredBin })
  if (binary?.binPath !== configuredBin) return undefined
  const { DEFAULT_BRIDGE_CONFIG: defaults } = await load("config.ts")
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
    events,
  )
}

const model = "gemini-4-neon"
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v)
const selection = (v: unknown) =>
  record(v) && Array.isArray(v.configOptions)
    ? v.configOptions
        .filter(record)
        .find(o => o.id === "model" || o.category === "model")
    : undefined
const blocked = (reason: string): AgentResult => ({
  status: "blocked",
  reason,
  output: "",
  usageTokens: 0,
})

export const createApprovalReviewer = (open: Open = connect) => {
  const lifetime = new AbortController()
  let tail = Promise.resolve()
  let current: ReturnType<typeof session> | undefined

  const session = () => {
    let client: Client | undefined
    let id: string | undefined
    let workspace: string | undefined
    let output: string | undefined
    let failure: string | undefined
    let turns = 0
    let bytes = 0
    const cancel = () => {
      if (id) client?.notify("session/cancel", { sessionId: id })
    }
    const deny = () => {
      failure = "Unexpected reviewer interaction"
      cancel()
    }
    const events: Events = {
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
          !id ||
          message.sessionId !== id
        ) {
          failure = "Unexpected reviewer session"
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
          failure = "Reviewer model changed"
        if (update.sessionUpdate === "agent_message_chunk") {
          if (
            output === undefined ||
            !record(update.content) ||
            update.content.type !== "text" ||
            typeof update.content.text !== "string"
          )
            failure = "Unexpected reviewer output"
          else output += update.content.text
        }
      },
    }
    const dispose = async () => {
      try {
        await client?.dispose()
      } finally {
        if (workspace) await rm(workspace, { recursive: true, force: true })
      }
    }
    const run = async (
      brief: string,
      signal: AbortSignal,
    ): Promise<AgentResult> => {
      signal.addEventListener("abort", cancel, { once: true })
      try {
        if (!client) {
          workspace = await mkdtemp(join(tmpdir(), "pi-approval-"))
          client = await open(events)
          if (!client || signal.aborted) return blocked("Reviewer unavailable")
          await client.ensureInitialized(signal)
          const created = await client.request(
            "session/new",
            { cwd: workspace, mcpServers: [] },
            { signal },
          )
          const option = selection(created)
          if (
            !record(created) ||
            typeof created.sessionId !== "string" ||
            !created.sessionId.trim() ||
            typeof option?.id !== "string"
          )
            return blocked("Invalid reviewer session")
          id = created.sessionId
          if (option.currentValue !== model) {
            const selected = await client.request(
              "session/set_config_option",
              { sessionId: id, configId: option.id, value: model },
              { signal },
            )
            if (selection(selected)?.currentValue !== model)
              return blocked("Reviewer model unavailable")
          }
        }
        if (signal.aborted || failure || !id)
          return blocked(failure ?? "Reviewer cancelled")
        output = ""
        const result = await client.request(
          "session/prompt",
          { sessionId: id, prompt: [{ type: "text", text: brief }] },
          { signal },
        )
        if (
          signal.aborted ||
          failure ||
          !record(result) ||
          result.stopReason !== "end_turn" ||
          !output.trim()
        )
          return blocked(failure ?? "Incomplete reviewer decision")
        turns++
        bytes += Buffer.byteLength(brief) + Buffer.byteLength(output)
        const total = record(result.usage)
          ? result.usage.totalTokens
          : undefined
        return {
          status: "completed",
          output,
          usageTokens:
            typeof total === "number" &&
            Number.isSafeInteger(total) &&
            total > 0
              ? total
              : 0,
        }
      } catch (error) {
        return blocked(
          signal.aborted
            ? "Reviewer cancelled"
            : error instanceof Error && /quota|429/i.test(error.message)
              ? "AGY quota exhausted"
              : "Reviewer ACP request failed",
        )
      } finally {
        output = undefined
        signal.removeEventListener("abort", cancel)
      }
    }
    return {
      run,
      dispose,
      expired: () => !!failure || turns >= 32 || bytes >= 1_000_000,
    }
  }

  const reset = async () => {
    const previous = current
    current = undefined
    await previous?.dispose()
  }
  const review = (brief: string, request: AbortSignal) => {
    const signal = AbortSignal.any([request, lifetime.signal])
    const decision = tail.then(async () => {
      if (signal.aborted) return blocked("Reviewer cancelled")
      if (current?.expired()) await reset()
      if (signal.aborted) return blocked("Reviewer cancelled")
      current ??= session()
      const result = await current.run(brief, signal)
      if (result.status !== "completed" || signal.aborted) await reset()
      return signal.aborted ? blocked("Reviewer cancelled") : result
    })
    tail = decision.then(
      () => {},
      () => {},
    )
    return decision
  }
  return {
    review,
    close: async () => {
      lifetime.abort()
      await tail
      await reset()
    },
  }
}

const sessions = new WeakMap<
  object,
  ReturnType<typeof createApprovalReviewer>
>()

export const reviewerFor = (owner: object) => {
  const reviewer = sessions.get(owner) ?? createApprovalReviewer()
  sessions.set(owner, reviewer)
  return reviewer
}

export const closeReviewer = async (owner: object) => {
  const reviewer = sessions.get(owner)
  sessions.delete(owner)
  await reviewer?.close()
}
