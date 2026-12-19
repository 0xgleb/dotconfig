import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const pkgRoot = process.argv[2]
assert.ok(pkgRoot, "package root argument is required")
const { AgyTurnMirrorBroker } = await import(
  pathToFileURL(resolve(pkgRoot, "src/tools/agy-mirror-tools.ts")).href
)

const standardOptions = [
  { optionId: "opt-allow-once", kind: "allow_once", name: "Allow once" },
  { optionId: "opt-allow-always", kind: "allow_always", name: "Allow always" },
  { optionId: "opt-reject-once", kind: "reject_once", name: "Reject once" },
]

test("file permissions await a bound classifier reply before opening a dialog", async () => {
  const path = "/workspace/scripts/check-repo-rules.nu"
  const calls: [string, any][] = []
  let prompts = 0
  const broker = new AgyTurnMirrorBroker({
    emit(name: string, request: any) {
      calls.push([name, request.input])
      request.respond(
        Promise.resolve({
          verdict: request.input.file.kind === "read" ? "allow" : "deny",
          reply: {
            outcome: {
              outcome: "selected",
              optionId:
                request.input.file.kind === "read"
                  ? "opt-allow-once"
                  : "opt-reject-once",
            },
          },
        }),
      )
    },
  })
  broker.setFallbackUiContext({
    hasUI: true,
    cwd: "/workspace/project",
    ui: {
      select: async () => {
        prompts++
      },
    },
  })
  for (const kind of ["read", "edit"]) {
    const toolCall = {
      toolCallId: kind,
      kind,
      locations: [{ path }],
      ...(kind === "edit"
        ? { content: [{ type: "diff", path, oldText: "a", newText: "b" }] }
        : {}),
    }
    const result = await broker.handlePermissionRequest({
      sessionId: "s",
      toolCall,
      options: standardOptions,
    })
    assert.equal(
      result.outcome.optionId,
      kind === "read" ? "opt-allow-once" : "opt-reject-once",
    )
    assert.equal(calls.at(-1)?.[0], "pi:acp-shell-approval.v1")
    assert.equal(calls.at(-1)?.[1].file.locations[0].path, path)
  }
  assert.equal(prompts, 0)
})

test("native run_workflow resolves the actual ACP permission without opening select", async () => {
  for (const verdict of ["allow", "deny"]) {
    const toolCall = {
      toolCallId: "workflow-1",
      kind: "other",
      title: "Run run_workflow",
      rawInput: { workflow: "review", args: ["--check"] },
    }
    const optionId = verdict === "allow" ? "opt-allow-once" : "opt-reject-once"
    const broker = new AgyTurnMirrorBroker({
      emit(name: string, request: any) {
        assert.equal(name, "pi:acp-shell-approval.v1")
        assert.deepEqual(request.input.native, toolCall)
        request.respond(
          Promise.resolve({
            verdict,
            reason: "policy",
            reply: { outcome: { outcome: "selected", optionId } },
          }),
        )
      },
    })
    broker.setFallbackUiContext({
      cwd: "/workspace",
      hasUI: true,
      ui: { select: async () => assert.fail("manual permission dialog") },
    })
    const result = await broker.handlePermissionRequest({
      sessionId: "s",
      toolCall,
      options: standardOptions,
    })
    assert.deepEqual(result, { outcome: { outcome: "selected", optionId } })
  }
})

const shellParams = (
  command: string,
  overrides: {
    readonly toolCall?: Record<string, unknown>
    readonly options?: readonly Record<string, unknown>[]
  } = {},
) => ({
  sessionId: "agy-session-1",
  toolCall: {
    toolCallId: "agy-call-1",
    kind: "execute",
    title: "Run command",
    rawInput: { command, cwd: "/Users/example/project" },
    ...overrides.toolCall,
  },
  options: overrides.options ?? standardOptions,
})

test("Auto rejection returns reject_once and relays feedback once without retrying the action", async () => {
  const source = readFileSync(
    resolve(pkgRoot, "src/session/turn-coordinator.ts"),
    "utf8",
  )
  const methods = [
    "handlePermissionRequest",
    "consumePumpForSingleStep",
    "startObservedSessionPrompt",
  ].map(name => {
    const start = source.indexOf(`private async ${name}(`)
    assert.ok(start > 0)
    return source.slice(start, source.indexOf("\n\t}", start) + 3)
  })
  const Controller = new Function(
    "isAntigravityUserInputRequest",
    stripTypeScriptTypes(`class Controller {${methods.join("\n")}}\n`) +
      "\nreturn Controller",
  )(() => false)
  const params = shellParams("python inventory.py")
  for (const manual of [false, true]) {
    const pump = { promptSeq: 1, finished: false }
    const ledger = {
      activePump: pump,
      agySessionId: params.sessionId,
      announcedMirrorCallIds: new Set(),
    }
    const broker = new AgyTurnMirrorBroker({
      emit(_: string, request: any) {
        request.respond(
          Promise.resolve(
            manual
              ? { verdict: "ask" }
              : {
                  verdict: "deny",
                  reason: "Use jq instead",
                  reply: {
                    outcome: {
                      outcome: "selected",
                      optionId: "opt-reject-once",
                    },
                  },
                },
          ),
        )
      },
    })
    broker.setFallbackUiContext({
      hasUI: true,
      cwd: "/workspace",
      ui: { select: async (_: string, labels: string[]) => labels[2] },
    })
    const prompts: any[] = []
    const writer: {
      message: { content: { type: string; text: string }[] }
      isTerminated?: boolean
      fail(): void
    } = {
      message: { content: [] },
      fail() {
        this.isTerminated = true
      },
    }
    const controller = Object.assign(new Controller(), {
      activeContext: { hasUI: true },
      activeDialogDepth: 0,
      mirrorBroker: broker,
      ledgersByAgyId: new Map([[params.sessionId, ledger]]),
      clearSteerYieldTimer() {},
      finishActivePump() {},
      emitUpstreamTelemetryForStep: async () => {},
      shiftPumpItemWithWatchdog: async () => ({
        kind: "prompt_done",
        promptSeq: 1,
        response: { stopReason: "end_turn" },
      }),
      startTrackedSessionPrompt(_: unknown, __: unknown, payload: unknown) {
        prompts.push(payload)
        writer.isTerminated = true
      },
    })
    const reply = await controller.handlePermissionRequest(params)
    assert.equal(reply.outcome.optionId, "opt-reject-once")
    const another = shellParams("different", {
      toolCall: { toolCallId: "second-call" },
    })
    await controller.handlePermissionRequest(another)
    await controller.consumePumpForSingleStep(ledger, pump, writer, {})
    assert.equal(prompts.length, 1)
    if (!manual) {
      assert.equal(prompts[0].prompt[0].text, "Use jq instead\nUse jq instead")
    }
    writer.isTerminated = false
    writer.message.content.push({ type: "text", text: "progress" })
    await controller.handlePermissionRequest(
      shellParams("third", { toolCall: { toolCallId: "third-call" } }),
    )
    await controller.consumePumpForSingleStep(ledger, pump, writer, {})
    assert.equal(prompts.length, 2)
    if (!manual) {
      assert.equal(prompts[1].prompt[0].text, "Use jq instead")
    }
    writer.isTerminated = false
    await controller.handlePermissionRequest(
      shellParams("fourth", { toolCall: { toolCallId: "fourth-call" } }),
    )
    await controller.consumePumpForSingleStep(ledger, pump, writer, {})
    assert.equal(prompts.length, 3)
    writer.isTerminated = false
    await controller.handlePermissionRequest(
      shellParams("fifth", { toolCall: { toolCallId: "fifth-call" } }),
    )
    await controller.consumePumpForSingleStep(ledger, pump, writer, {})
    assert.equal(prompts.length, 3)
    if (!manual) {
      assert.equal(prompts[0].sessionId, params.sessionId)
      assert.match(prompts[0].prompt[0].text, /Use jq instead/)
      assert.doesNotMatch(prompts[0].prompt[0].text, /python inventory/)
    }
  }
})

test("unavailable or invalid decisions reject without a permission dialog", async () => {
  for (const events of [
    undefined,
    { emit() {} },
    {
      emit(_: string, request: any) {
        request.respond(Promise.reject(new Error("offline")))
      },
    },
    {
      emit(_: string, request: any) {
        request.respond(
          Promise.resolve({
            verdict: "allow",
            reply: {
              outcome: { outcome: "selected", optionId: "opt-allow-always" },
            },
          }),
        )
      },
    },
  ]) {
    const broker = new AgyTurnMirrorBroker(events)
    broker.setFallbackUiContext({
      hasUI: true,
      cwd: "/workspace",
      ui: { select: async () => assert.fail("manual permission") },
    })
    for (const params of [
      shellParams("pwd"),
      shellParams("", { toolCall: { kind: "other", rawInput: undefined } }),
    ]) {
      const reply = await broker.handlePermissionRequest(params)
      assert.equal(reply.outcome.optionId, "opt-reject-once")
      if (
        events &&
        events.emit.length === 0 &&
        params.toolCall.rawInput?.command
      ) {
        assert.match(
          broker.classifierDecline(reply) ?? "",
          /No ACP approval listener responded/i,
        )
      }
    }
  }
})

test("Pi Auto returns one-time decisions and fails closed on uncertainty or warnings", async () => {
  const received: any[] = []
  let selectCalls = 0
  const records: any[] = []
  const notices: string[] = []
  const events = {
    emit(name: string, payload: any) {
      if (name !== "pi:acp-shell-approval.v1") return
      received.push(payload)
      const cmd = payload.input?.command
      if (cmd === "git status" && !payload.hasHumanWarning) {
        payload.respond(
          Promise.resolve({
            verdict: "allow",
            reply: {
              outcome: { outcome: "selected", optionId: "opt-allow-once" },
            },
            reason: "Allowed routine command.",
          }),
        )
        return
      }
      if (cmd === "cat .env") {
        payload.respond(
          Promise.resolve({
            verdict: "deny",
            reply: {
              outcome: { outcome: "selected", optionId: "opt-reject-once" },
            },
            reason: "Blocked secret read.",
          }),
        )
        return
      }
      payload.respond(
        Promise.resolve({
          verdict: "ask",
          reply: undefined,
          reason: "Needs human approval.",
        }),
      )
    },
  }
  const broker = new AgyTurnMirrorBroker(events, (entry: any) =>
    records.push(entry),
  )
  broker.setFallbackUiContext({
    hasUI: true,
    cwd: "/Users/example/project",
    ui: {
      notify: (text: string) => notices.push(text),
      select: async (_title: string, labels: string[]) => {
        selectCalls++
        return labels[0]
      },
    },
  })

  const allowed = await broker.handlePermissionRequest(
    shellParams("git status"),
  )
  assert.deepEqual(allowed, {
    outcome: { outcome: "selected", optionId: "opt-allow-once" },
  })
  assert.equal(selectCalls, 0)
  assert.deepEqual(received[0]?.input, {
    sessionId: "agy-session-1",
    toolCallId: "agy-call-1",
    command: "git status",
    cwd: "/Users/example/project",
  })

  const denied = await broker.handlePermissionRequest(shellParams("cat .env"))
  assert.deepEqual(denied, {
    outcome: { outcome: "selected", optionId: "opt-reject-once" },
  })
  assert.equal(selectCalls, 0)

  assert.equal(notices[0], "Blocked secret read.")
  assert.deepEqual(
    records.map(r => r.verdict),
    ["allow", "deny"],
  )
  assert.equal(records[1].reason, "Blocked secret read.")
  assert.equal(records[1].toolCallId, "agy-call-1")

  const ambiguous = await broker.handlePermissionRequest(
    shellParams("custom-tool --mutate"),
  )
  assert.equal(selectCalls, 0)
  assert.deepEqual(ambiguous, {
    outcome: { outcome: "selected", optionId: "opt-reject-once" },
  })

  const warned = await broker.handlePermissionRequest(
    shellParams("git status", {
      options: [
        {
          optionId: "opt-allow-once",
          kind: "allow_once",
          name: "Allow once",
          _meta: {
            "agy.security.warning": {
              title: "Dangerous command",
            },
          },
        },
      ],
    }),
  )
  assert.equal(selectCalls, 0)
  assert.equal(warned.outcome.outcome, "cancelled")
})

test("Mirrored tool failure surfaces the classifier verdict instead of generic AGY denial text", async () => {
  const broker = new AgyTurnMirrorBroker({
    emit(_: string, request: any) {
      request.respond(
        Promise.resolve({
          verdict: "deny",
          reason: "Blocked secret read.",
          reply: {
            outcome: { outcome: "selected", optionId: "opt-reject-once" },
          },
        }),
      )
    },
  })
  const uiCtx = {
    hasUI: true,
    cwd: "/Users/example/project",
    ui: { select: async () => assert.fail("manual permission dialog") },
  }
  broker.setFallbackUiContext(uiCtx)
  broker.registerOrUpdateCall("agy-session-1", {
    toolCallId: "agy-call-chat-1",
    kind: "execute",
    title: "Run command",
    status: "in_progress",
    rawInput: { command: "cat .env", cwd: "/Users/example/project" },
  })
  const pending = broker.executeMirrorCall(
    "agy-call-chat-1",
    undefined,
    undefined,
    uiCtx,
  )
  await broker.handlePermissionRequest(
    shellParams("cat .env", { toolCall: { toolCallId: "agy-call-chat-1" } }),
  )
  broker.registerOrUpdateCall("agy-session-1", {
    toolCallId: "agy-call-chat-1",
    kind: "execute",
    title: "Run command",
    status: "failed",
    content: [
      {
        type: "content",
        content: {
          type: "text",
          text: "permission check failed: user denied permission",
        },
      },
    ],
  })
  await assert.rejects(
    pending,
    (err: unknown) =>
      err instanceof Error && err.message === "Blocked secret read.",
  )
})

test("Ongoing AGY session anchor reattaches when mountDigest changes across reload", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } =
    await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const { findBranchAnchorForHistory, AGY_SESSION_ANCHOR_CUSTOM_TYPE } =
    await import(
      pathToFileURL(resolve(pkgRoot, "src/session/checkpoint-sync.ts")).href
    )
  const { computeTranscriptDigest } = await import(
    pathToFileURL(resolve(pkgRoot, "src/session/reconcile.ts")).href
  )

  const agyDataDir = mkdtempSync(join(tmpdir(), "agy-anchor-test-"))
  try {
    const convDir = join(agyDataDir, "conversations")
    mkdirSync(convDir, { recursive: true })
    writeFileSync(join(convDir, "agy-session-reload.db"), "")
    const priorMessages = [
      { role: "user", content: [{ type: "text", text: "hello" }] },
      { role: "assistant", content: [{ type: "text", text: "hi" }] },
    ]
    const anchor = {
      version: 1,
      agySessionId: "agy-session-reload",
      toolMode: "agy-tools",
      transcriptDigest: computeTranscriptDigest(priorMessages),
      messageCount: priorMessages.length,
      mountDigest: "old-mount-digest-before-reload",
      toolsDigest: "tools-digest",
    }
    const result = findBranchAnchorForHistory({
      branchEntries: [
        {
          type: "custom",
          customType: AGY_SESSION_ANCHOR_CUSTOM_TYPE,
          data: anchor,
        },
      ],
      priorMessages,
      toolMode: "agy-tools",
      mountDigest: "new-mount-digest-after-reload",
      config: { geminiDir: agyDataDir, appDataDirName: "." },
    })
    assert.equal(result.kind, "exact")
    assert.equal(result.anchor.agySessionId, "agy-session-reload")
  } finally {
    rmSync(agyDataDir, { recursive: true, force: true })
  }
})

test("TurnCoordinator resets consecutive declineRelays after an allowed tool permission", async () => {
  const source = readFileSync(
    resolve(pkgRoot, "src/session/turn-coordinator.ts"),
    "utf8",
  )
  const methods = [
    "handlePermissionRequest",
    "consumePumpForSingleStep",
    "startObservedSessionPrompt",
  ].map(name => {
    const start = source.indexOf(`private async ${name}(`)
    assert.ok(start > 0)
    return source.slice(start, source.indexOf("\n\t}", start) + 3)
  })
  const Controller = new Function(
    "isAntigravityUserInputRequest",
    stripTypeScriptTypes(`class Controller {${methods.join("\n")}}\n`) +
      "\nreturn Controller",
  )(() => false)
  const broker = new AgyTurnMirrorBroker({
    emit(_: string, request: any) {
      const cmd = request.input?.command
      request.respond(
        Promise.resolve(
          cmd === "but status"
            ? {
                verdict: "allow",
                reason: "Read-only status",
                reply: {
                  outcome: { outcome: "selected", optionId: "opt-allow-once" },
                },
              }
            : {
                verdict: "deny",
                reason: "Blocked command",
                reply: {
                  outcome: { outcome: "selected", optionId: "opt-reject-once" },
                },
              },
        ),
      )
    },
  })
  broker.setFallbackUiContext({
    hasUI: true,
    cwd: "/workspace",
    ui: { select: async () => assert.fail("manual permission dialog") },
  })
  const pump = { promptSeq: 1, finished: false, declineRelays: 2 }
  const ledger = {
    activePump: pump,
    agySessionId: "agy-session-1",
    announcedMirrorCallIds: new Set(),
  }
  const prompts: any[] = []
  const writer: {
    message: { content: unknown[] }
    isTerminated?: boolean
    fail(): void
  } = {
    message: { content: [] },
    fail() {
      this.isTerminated = true
    },
  }
  const controller = Object.assign(new Controller(), {
    activeContext: { hasUI: true },
    activeDialogDepth: 0,
    mirrorBroker: broker,
    ledgersByAgyId: new Map([["agy-session-1", ledger]]),
    clearSteerYieldTimer() {},
    finishActivePump() {},
    emitUpstreamTelemetryForStep: async () => {},
    shiftPumpItemWithWatchdog: async () => ({
      kind: "prompt_done",
      promptSeq: 1,
      response: { stopReason: "end_turn" },
    }),
    startTrackedSessionPrompt(_: unknown, __: unknown, payload: unknown) {
      prompts.push(payload)
      writer.isTerminated = true
    },
  })

  // Allowed tool call resets consecutive declineRelays from 2 -> 0.
  const allowReply = await controller.handlePermissionRequest(
    shellParams("but status", { toolCall: { toolCallId: "call-allow-1" } }),
  )
  assert.equal(allowReply.outcome.optionId, "opt-allow-once")
  assert.equal(pump.declineRelays, 0)

  // Subsequent denials after progress relay cleanly beyond 3 cumulative denials in a turn.
  for (let i = 1; i <= 2; i++) {
    writer.isTerminated = false
    await controller.handlePermissionRequest(
      shellParams("cat .env", { toolCall: { toolCallId: `call-deny-${i}` } }),
    )
    await controller.consumePumpForSingleStep(ledger, pump, writer, {})
  }
  assert.equal(prompts.length, 2)
})
