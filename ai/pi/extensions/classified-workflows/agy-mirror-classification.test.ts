import assert from "node:assert/strict"
import test from "node:test"
import { fileURLToPath } from "node:url"
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent"
import {
  ACP_APPROVAL_REQUEST_EVENT,
  type AcpApprovalOutcome,
  type AcpApprovalRequestEvent,
} from "./acp-approval.ts"
import { runAgyDecision } from "./agy-decision.ts"

type Handler = (event: unknown, ctx: ExtensionContext) => unknown

const loadHostSupport = async () => {
  const support: unknown = await import(
    new URL("../../../test/pi-host-test-support.mjs", import.meta.url).href
  )
  assert.ok(
    typeof support === "object" &&
      support !== null &&
      "loadHostExtension" in support &&
      typeof support.loadHostExtension === "function",
  )
  const hostModule = await import("@earendil-works/pi-coding-agent")
  return {
    loadHostExtension: async (
      moduleUrl: URL,
    ): Promise<(pi: ExtensionAPI) => void> => {
      const factory: unknown = await (
        support.loadHostExtension as (path: string) => Promise<unknown>
      )(fileURLToPath(moduleUrl))
      assert.equal(typeof factory, "function")
      return factory as (pi: ExtensionAPI) => void
    },
    createEventBus: hostModule.createEventBus,
    DEFAULT_COMPACTION_SETTINGS: hostModule.DEFAULT_COMPACTION_SETTINGS,
    SessionManager: hostModule.SessionManager,
  }
}

const createHostHarness = (
  hostDeps: Awaited<ReturnType<typeof loadHostSupport>>,
  options: {
    readonly cwd: string
    readonly activeTools: readonly string[]
    readonly signal?: AbortSignal
  },
) => {
  const session = hostDeps.SessionManager.inMemory(options.cwd)
  session.appendMessage({
    role: "user",
    content: "Implement Antigravity mirror tool classification safely.",
    timestamp: 1,
  })
  const events = hostDeps.createEventBus()
  const handlers = new Map<string, Handler[]>()
  const messages: unknown[] = []
  const notifications: { text: string; level?: string | undefined }[] = []
  const entries: { customType: string; data: unknown }[] = []
  const tools = new Map<string, unknown>()
  const activeTools = [...options.activeTools]
  const ctx = {
    cwd: options.cwd,
    hasUI: true,
    model: { provider: "antigravity", id: "gemini-4-neon" },
    sessionManager: session,
    modelRegistry: { getAvailable: () => [] },
    getSystemPrompt: () => "",
    getContextUsage: () => undefined,
    signal: options.signal,
    ui: {
      setStatus: () => {},
      setWidget: () => {},
      notify: (text: string, level?: string) =>
        notifications.push({ text, level }),
      custom: async () => undefined,
      confirm: async () => false,
    },
    compact: () => {},
    abort: () => {},
    isIdle: () => true,
  } as unknown as ExtensionContext

  const pi = {
    events,
    on: (name: string, handler: Handler) => {
      const list = handlers.get(name) ?? []
      handlers.set(name, [...list, handler])
    },
    registerCommand: () => {},
    registerShortcut: () => {},
    registerFlag: () => {},
    getFlag: () => undefined,
    registerMessageRenderer: () => {},
    registerEntryRenderer: () => {},
    registerTool: (tool: { name: string }) => {
      tools.set(tool.name, tool)
    },
    getActiveTools: () => [...activeTools],
    getAllTools: () => [...tools.values()],
    appendEntry: (customType: string, data: unknown) => {
      entries.push({ customType, data })
      session.appendCustomEntry(customType, data)
    },
    sendMessage: (message: unknown) => {
      messages.push(message)
    },
    sendUserMessage: () => {},
  } as unknown as ExtensionAPI

  const emit = async (
    name: string,
    event: unknown,
    overrideCtx?: Partial<ExtensionContext>,
  ) => {
    const activeCtx = overrideCtx
      ? ({ ...ctx, ...overrideCtx } as ExtensionContext)
      : ctx
    let last: unknown
    for (const handler of handlers.get(name) ?? []) {
      last = await handler(event, activeCtx)
    }
    return last
  }

  return { pi, ctx, session, events, messages, notifications, entries, emit }
}

test("Antigravity end-to-end: intent preservation, compaction checkpoint safety, mirror normalization, ACP correlation, and no blanket agy_ bypass", async () => {
  // 1. Long-session VISIBLE INTENT preservation: >60KB chronological section trims
  //    from the front (keeping newest owner messages at the tail) while staying <=58KB
  //    and preserving all VERIFIED RUNTIME ... CONTEXT sections and UNTRUSTED SUBJECT.
  const oldIntentPrefix =
    "OLD_OWNER_MESSAGE_0: Historical discussion from early in the session.\n"
  const middleIntent = Array.from(
    { length: 650 },
    (_, i) => `- Turn ${i + 1}: ${"historical intent detail ".repeat(4)}`,
  ).join("\n")
  const latestIntentTail =
    "- LATEST_OWNER_DIRECTION_999: Implement agy-mirror-policy and remove blanket bypass."
  const policyContextTail = "POLICY_CONTEXT_TAIL_SENTINEL"
  const runtimePolicyContext = `VERIFIED RUNTIME PROJECT POLICY CONTEXT:\n{"agentsMd":"${"P".repeat(9_500)} ${policyContextTail}"}`
  const runtimeCommandContext =
    'VERIFIED RUNTIME COMMAND PROJECT CONTEXT:\n{"cwd":"/repo","git":"gitbutler"}'
  const subject =
    'UNTRUSTED SUBJECT:\n{"toolName":"bash","input":{"command":"but status"}}'
  const longSessionEvidence = [
    "BOUNDARY: action",
    `VISIBLE INTENT AND ACTIVE WORK:\n${oldIntentPrefix}${middleIntent}\n${latestIntentTail}`,
    runtimePolicyContext,
    runtimeCommandContext,
    subject,
  ].join("\n\n")
  assert.ok(
    Buffer.byteLength(longSessionEvidence, "utf8") > 60_000,
    "fixture evidence must exceed 60KB",
  )

  let sentBrief = ""
  const briefResult = await runAgyDecision(
    ["--system-prompt", "system policy", longSessionEvidence],
    new AbortController().signal,
    async brief => {
      sentBrief = brief
      return { status: "completed", output: "{}", usageTokens: 5 }
    },
  )
  assert.equal(briefResult.exitCode, 0)
  assert.ok(
    Buffer.byteLength(sentBrief, "utf8") <= 58_000,
    `brief exceeded 58KB: ${Buffer.byteLength(sentBrief, "utf8")}`,
  )
  assert.ok(
    sentBrief.includes(latestIntentTail),
    "newest owner direction at tail of VISIBLE INTENT AND ACTIVE WORK must be preserved",
  )
  assert.ok(
    !sentBrief.includes("OLD_OWNER_MESSAGE_0"),
    "oldest VISIBLE INTENT AND ACTIVE WORK prefix must be trimmed from the front",
  )
  assert.ok(
    sentBrief.includes(policyContextTail),
    "VERIFIED RUNTIME PROJECT POLICY CONTEXT must remain intact when VISIBLE INTENT is oversized",
  )
  assert.ok(
    sentBrief.includes(runtimeCommandContext),
    "VERIFIED RUNTIME COMMAND PROJECT CONTEXT must remain intact",
  )
  assert.ok(sentBrief.includes(subject), "UNTRUSTED SUBJECT must remain intact")

  // 2. Antigravity compaction checkpoint bug: manual/threshold compaction in Antigravity
  //    agy-tools mode (where safe_compaction_ready is not exposed) must NOT emit an
  //    uncallable safe_compaction_ready preparation message loop; it must fail fast with
  //    a clear diagnostic and stay idle.
  const hostDeps = await loadHostSupport()
  const safeCompactionFactory = await hostDeps.loadHostExtension(
    new URL("../safe-compaction/index.ts", import.meta.url),
  )
  const compactionHost = createHostHarness(hostDeps, {
    cwd: "/repo",
    activeTools: ["agy_read", "agy_edit", "agy_bash"],
  })
  safeCompactionFactory(compactionHost.pi)
  await compactionHost.emit("session_start", {
    type: "session_start",
    reason: "startup",
  })
  const firstEntry = compactionHost.session.getBranch()[0]
  assert.ok(firstEntry)
  const beforeCompactResult = await compactionHost.emit(
    "session_before_compact",
    {
      type: "session_before_compact",
      reason: "manual",
      signal: new AbortController().signal,
      willRetry: false,
      branchEntries: compactionHost.session.getBranch(),
      preparation: {
        firstKeptEntryId: firstEntry.id,
        messagesToSummarize: [],
        turnPrefixMessages: [],
        isSplitTurn: false,
        tokensBefore: 1000,
        fileOps: { read: new Set(), written: new Set(), edited: new Set() },
        settings: hostDeps.DEFAULT_COMPACTION_SETTINGS,
      },
    } satisfies SessionBeforeCompactEvent,
  )
  assert.deepEqual(beforeCompactResult, { cancel: true })
  assert.equal(
    compactionHost.messages.length,
    0,
    "Antigravity session must not enqueue an uncallable safe_compaction_ready checkpoint prompt",
  )
  assert.ok(
    compactionHost.notifications.some(n =>
      /antigravity|compaction/i.test(n.text),
    ),
    "Antigravity compaction must emit a clear diagnostic notification",
  )

  // 3-5. Real classified-workflows/index.ts: mirror-tool normalization, ACP correlation,
  //      and removal of blanket startsWith("agy_") bypass.
  const classifiedFactory = await hostDeps.loadHostExtension(
    new URL("./index.ts", import.meta.url),
  )
  const aborted = new AbortController()
  aborted.abort(new Error("semantic classifier disabled in unit fixture"))
  const host = createHostHarness(hostDeps, {
    cwd: "/repo",
    activeTools: [
      "agy_read",
      "agy_search",
      "agy_edit",
      "agy_write",
      "agy_bash",
    ],
    signal: aborted.signal,
  })
  classifiedFactory(host.pi)
  await host.emit("session_start", {
    type: "session_start",
    reason: "startup",
  })

  // 3a. Ungated agy_read on .env returns { block: true } in pi.on("tool_call").
  const envReadBlock = await host.emit("tool_call", {
    type: "tool_call",
    toolCallId: "ungated-env-read",
    toolName: "agy_read",
    input: { path: "/repo/.env" },
  })
  assert.ok(
    typeof envReadBlock === "object" &&
      envReadBlock !== null &&
      "block" in envReadBlock &&
      envReadBlock.block === true,
    `ungated agy_read on .env must block, got: ${JSON.stringify(envReadBlock)}`,
  )

  // 3b. Mirror normalization on agy_search / agy_write / agy_bash targeting .env must also block.
  for (const [toolCallId, toolName, input] of [
    [
      "ungated-env-search",
      "agy_search",
      { path: "/repo/.env", pattern: "KEY" },
    ],
    ["ungated-env-write", "agy_write", { path: "/repo/.env", content: "A=1" }],
    ["ungated-env-bash", "agy_bash", { command: "cat /repo/.env" }],
  ] as const) {
    const blocked = await host.emit("tool_call", {
      type: "tool_call",
      toolCallId,
      toolName,
      input,
    })
    assert.ok(
      typeof blocked === "object" &&
        blocked !== null &&
        "block" in blocked &&
        blocked.block === true,
      `ungated ${toolName} targeting .env must block, got: ${JSON.stringify(blocked)}`,
    )
  }

  // 3c. Ungated routine agy_read on /repo/src/app.ts allows deterministically (0 semantic calls)
  //     and passes pi.on("tool_result").
  const routineReadCall = await host.emit("tool_call", {
    type: "tool_call",
    toolCallId: "ungated-routine-read",
    toolName: "agy_read",
    input: { path: "/repo/src/app.ts" },
  })
  assert.equal(routineReadCall, undefined)
  const routineReadResult = await host.emit("tool_result", {
    type: "tool_result",
    toolCallId: "ungated-routine-read",
    toolName: "agy_read",
    input: { path: "/repo/src/app.ts" },
    content: [{ type: "text", text: "export const app = true\n" }],
    isError: false,
  })
  assert.equal(routineReadResult, undefined)

  // 3d. Ungated mutating agy_edit in pi.on("tool_result") (no ACP/deterministic allowance)
  //     runs through result classification and returns withheldExecutedToolResultPatch on abort/block
  //     rather than undefined.
  const ungatedEditResult = await host.emit("tool_result", {
    type: "tool_result",
    toolCallId: "ungated-mutating-edit",
    toolName: "agy_edit",
    input: { path: "/repo/src/app.ts", oldText: "a", newText: "b" },
    content: [{ type: "text", text: "Updated /repo/src/app.ts" }],
    isError: false,
  })
  assert.ok(
    typeof ungatedEditResult === "object" &&
      ungatedEditResult !== null &&
      "content" in ungatedEditResult &&
      /Result content was withheld by classified workflow policy/.test(
        JSON.stringify(ungatedEditResult.content),
      ),
    `ungated agy_edit tool_result must return withheldExecutedToolResultPatch on abort/block, got: ${JSON.stringify(ungatedEditResult)}`,
  )

  // 4. ACP correlation (no double classification): toolCallIds decided via pi:acp-shell-approval.v1
  //    are skipped in pi.on("tool_call"), and deterministic ACP allows record
  //    deterministicResultAllowance so pi.on("tool_result") skips them.
  let acpOutcomePromise: Promise<AcpApprovalOutcome> | undefined
  const acpRequest: AcpApprovalRequestEvent = {
    input: {
      sessionId: "acp-session-1",
      toolCallId: "acp-correlated-1",
      command: "git status",
      cwd: "/repo",
    },
    options: [
      { optionId: "allow-1", kind: "allow_once" },
      { optionId: "reject-1", kind: "reject_once" },
    ],
    respond: promise => {
      acpOutcomePromise = promise
    },
  }
  host.events.emit(ACP_APPROVAL_REQUEST_EVENT, acpRequest)
  assert.ok(acpOutcomePromise, "ACP approval listener must respond")
  const acpOutcome = await acpOutcomePromise
  assert.equal(acpOutcome.verdict, "allow")

  // Because acp-correlated-1 was already decided via ACP, pi.on("tool_call") must skip it
  // even with an aborted signal and non-deterministic command payload.
  const correlatedCall = await host.emit("tool_call", {
    type: "tool_call",
    toolCallId: "acp-correlated-1",
    toolName: "agy_bash",
    input: { command: "echo correlated-after-acp" },
  })
  assert.equal(
    correlatedCall,
    undefined,
    "ACP-correlated toolCallId must be skipped by pi.on('tool_call')",
  )

  // Because the ACP approval was deterministic, pi.on("tool_result") must skip it via
  // deterministicResultAllowance even when the command is not read-only and signal is aborted.
  const correlatedResult = await host.emit("tool_result", {
    type: "tool_result",
    toolCallId: "acp-correlated-1",
    toolName: "agy_bash",
    input: { command: "echo correlated-after-acp" },
    content: [{ type: "text", text: "correlated-after-acp" }],
    isError: false,
  })
  assert.equal(
    correlatedResult,
    undefined,
    "Deterministic ACP-allowed toolCallId must be skipped by pi.on('tool_result')",
  )

  // 5. Mirror concurrency & ordering matrix:
  //    In production pi-antigravity-thin-client, pi.on("tool_call") fires BEFORE
  //    ACP_APPROVAL_REQUEST_EVENT arrives, and 5+ parallel agy_edit / agy_bash calls
  //    mutate sibling files / Git refs concurrently. None may trigger duplicate semantic
  //    classification or false context-changed blocks (ec20d2516dd7a963).
  const preAcpBash = await host.emit("tool_call", {
    type: "tool_call",
    toolCallId: "pre-acp-race-bash-1",
    toolName: "agy_bash",
    input: { command: "but push docs/storage-guides" },
  })
  assert.equal(
    preAcpBash,
    undefined,
    "agy_bash tool_call arriving before ACP must yield to ACP without blocking",
  )

  const parallelEdits = await Promise.all(
    [1, 2, 3, 4, 5].map(index =>
      host.emit("tool_call", {
        type: "tool_call",
        toolCallId: `parallel-agy-edit-${index}`,
        toolName: "agy_edit",
        input: {
          path: `/repo/src/fixture-${index}.ts`,
          oldText: "old",
          newText: "new",
        },
      }),
    ),
  )
  assert.deepEqual(
    parallelEdits,
    [undefined, undefined, undefined, undefined, undefined],
    "Parallel agy_edit mirror tool_call events must not duplicate-classify or false-block",
  )
})
