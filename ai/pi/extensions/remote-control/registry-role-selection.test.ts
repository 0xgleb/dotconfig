import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setImmediate } from "node:timers/promises"
import test from "node:test"
import { fileURLToPath } from "node:url"
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent"
import { Effect } from "effect"
import { makeRemoteBridgeStore } from "./sqlite-store.ts"
import { remoteBridgeDatabasePath } from "./paths.ts"
import { BRIDGE_AGENT_TTL_MS, BRIDGE_MESSAGE_TTL_MS } from "./protocol.ts"

import { REMOTE_CAPABILITY_MESSAGE } from "../shared/remote-capability.ts"

type Hook = (event: unknown, ctx: ExtensionContext) => unknown

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const support: unknown = await import(
  new URL("../../../test/pi-host-test-support.mjs", import.meta.url).href
)
assert.ok(record(support) && typeof support.loadHostExtension === "function")
const factory: unknown = await support.loadHostExtension(
  fileURLToPath(new URL("./index.ts", import.meta.url)),
)
assert.ok(typeof factory === "function")

const fixture = async (t: test.TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "pi-routing-role-"))
  const previousStateHome = process.env.XDG_STATE_HOME
  process.env.XDG_STATE_HOME = root
  const sessionId = "routing-role-fixture"
  const ownProject = join(root, "dispatcher")
  const targetProject = join(root, "target")
  const store = makeRemoteBridgeStore(
    remoteBridgeDatabasePath(root, "/unused-home"),
  )
  const hooks = new Map<string, Set<Hook>>()
  const listeners = new Map<string, Set<(value: unknown) => void>>()
  const prompts: string[] = []
  const entries: unknown[] = []
  let tools = ["todo", "bash"]

  const ui = {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
    getEditorText: () => "",
  } satisfies Pick<
    ExtensionUIContext,
    "setStatus" | "setWidget" | "notify" | "getEditorText"
  >
  const sessionManager = {
    getSessionId: () => sessionId,
    getBranch: () => [],
  } satisfies Pick<
    ExtensionContext["sessionManager"],
    "getSessionId" | "getBranch"
  >
  const partialSession: Partial<ExtensionContext["sessionManager"]> =
    sessionManager
  const partialUi: Partial<ExtensionUIContext> = ui
  const modelIdentity: Partial<NonNullable<ExtensionContext["model"]>> = {
    provider: "ollama",
    id: "routing-fixture",
  }
  const context = {
    cwd: ownProject,
    mode: "print",
    hasUI: false,
    model: modelIdentity as NonNullable<ExtensionContext["model"]>,
    isIdle: () => true,
    hasPendingMessages: () => false,
    sessionManager: partialSession as ExtensionContext["sessionManager"],
    ui: partialUi as ExtensionUIContext,
  } satisfies Partial<ExtensionContext>
  const ctx = context as ExtensionContext

  const emit = async (name: string, event: unknown = {}) => {
    for (const hook of hooks.get(name) ?? []) await hook(event, ctx)
  }

  t.after(async () => {
    try {
      await emit("session_shutdown", { reason: "reload" })
      await setImmediate()
    } finally {
      if (previousStateHome === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = previousStateHome
      rmSync(root, { recursive: true })
    }
  })

  const on: ExtensionAPI["on"] = (name, handler) => {
    const callbacks = hooks.get(name) ?? new Set()
    // The fixture drives only the captured lifecycle-event projections below.
    const callback = handler as unknown as Hook
    callbacks.add(callback)
    hooks.set(name, callbacks)
    return () => {
      callbacks.delete(callback)
    }
  }
  const pi = {
    events: {
      on: (name: string, callback: (value: unknown) => void) => {
        const callbacks = listeners.get(name) ?? new Set()
        callbacks.add(callback)
        listeners.set(name, callbacks)
        return () => {
          callbacks.delete(callback)
        }
      },
      emit: (name: string, value: unknown) => {
        for (const callback of listeners.get(name) ?? []) callback(value)
      },
    },
    on,
    registerTool: () => {},
    registerCommand: () => {},
    appendEntry: (_type, value) => {
      entries.push(value)
    },
    getSessionName: () => "Routing fixture",
    getActiveTools: () => [...tools],
    setActiveTools: values => {
      tools = [...values]
    },
    sendMessage: (message, options) => {
      assert.equal(message.customType, REMOTE_CAPABILITY_MESSAGE)
      assert.equal(message.display, false)
      assert.equal(options?.triggerTurn, undefined)
    },
    sendUserMessage: content => {
      prompts.push(
        typeof content === "string"
          ? content
          : content
              .flatMap(part => (part.type === "text" ? [part.text] : []))
              .join("\n"),
      )
    },
  } satisfies Pick<
    ExtensionAPI,
    | "events"
    | "on"
    | "registerTool"
    | "registerCommand"
    | "appendEntry"
    | "getSessionName"
    | "getActiveTools"
    | "setActiveTools"
    | "sendMessage"
    | "sendUserMessage"
  >
  const partialHost: Partial<ExtensionAPI> = pi
  factory(partialHost as ExtensionAPI)

  for (const [id, cwd] of [
    [sessionId, ownProject],
    ["target-fixture", targetProject],
  ] as const) {
    await Effect.runPromise(
      store.heartbeatAgent({
        id,
        label: id,
        cwd,
        accepting: true,
        workDelivery: "native-pi",
        now: Date.now(),
        ttlMs: BRIDGE_AGENT_TTL_MS,
      }),
    )
  }
  const originals = [
    "Inspect the first module.\nPreserve its constraint.",
    "Inspect the second module without unrelated edits.",
  ]
  const messages = []
  for (const [index, text] of originals.entries()) {
    messages.push(
      await Effect.runPromise(
        store.enqueue({
          targetAgentId: sessionId,
          requesterId: "telegram-owner-fixture",
          dedupeKey: `fixture-${index}`,
          text,
          now: Date.now(),
          ttlMs: BRIDGE_MESSAGE_TTL_MS,
        }),
      ),
    )
  }

  return {
    originals,
    messages,
    store,
    tools: () => [...tools],
    prompts: () => [...prompts],
    start: async () => {
      await emit("session_start")
    },
  }
}

test("a dispatcher without an explicit recipient returns each original message with a selection error", async t => {
  const f = await fixture(t)
  await f.start()
  for (const [index, message] of f.messages.entries()) {
    const read = () => Effect.runPromise(f.store.get(message.id, Date.now()))
    let result = await read()
    for (
      let i = 0;
      i < 100 && result.status !== "completed" && f.prompts().length === 0;
      i++
    ) {
      await setImmediate()
      result = await read()
    }
    assert.equal(result.status, "completed")
    assert.equal(result.text, f.originals[index])
    assert.match(result.response, /No recipient selected/)
  }
  assert.deepEqual(f.prompts(), [])
  assert.deepEqual(f.tools(), ["todo", "bash"])
})
