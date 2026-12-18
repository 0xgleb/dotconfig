import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { Effect } from "effect"
import { registryStateRoot } from "./paths.ts"
import { makeSqliteRegistryStore } from "./sqlite-store.ts"

const host = await import(
  new URL("../../../test/pi-host-test-support.mjs", import.meta.url).href
)
const extensionPath = fileURLToPath(new URL("./index.ts", import.meta.url))
const factory: unknown = await host.loadHostExtension(extensionPath)
assert.ok(typeof factory === "function")

test("worker receipts only acknowledge the targeted message actually displayed", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-bridge-receipt-"))
  const store = makeSqliteRegistryStore(registryStateRoot(root, root))
  const handlers = new Map<
    string,
    (event: unknown, ctx: ExtensionContext) => unknown
  >()
  const bus = new Map<string, (payload: unknown) => void>()
  const displayed: string[] = []
  const tools = new Map<string, Parameters<ExtensionAPI["registerTool"]>[0]>()
  const noop = () => {}
  const pi = {
    on: (
      name: string,
      handler: (event: unknown, ctx: ExtensionContext) => unknown,
    ) => handlers.set(name, handler),
    events: {
      on: (name: string, callback: (payload: unknown) => void) =>
        bus.set(name, callback),
      emit: (name: string, payload: unknown) => bus.get(name)?.(payload),
    },
    registerMessageRenderer: noop,
    registerCommand: noop,
    registerTool: (tool: Parameters<ExtensionAPI["registerTool"]>[0]) =>
      tools.set(tool.name, tool),
    getSessionName: () => undefined,
    appendEntry: noop,
    sendMessage: (message: { content: string }) =>
      displayed.push(message.content),
  } as unknown as ExtensionAPI
  const sessionId = "bridge-receipt-fixture"
  const policy = "fixture policy"
  const ctx = {
    cwd: root,
    hasUI: false,
    getSystemPrompt: () => policy,
    isIdle: () => true,
    hasPendingMessages: () => false,
    sessionManager: { getSessionId: () => sessionId, getBranch: () => [] },
    ui: {
      setStatus: noop,
      setWidget: noop,
      notify: noop,
      getEditorText: () => "",
    },
  } as unknown as ExtensionContext
  const stateHome = process.env.XDG_STATE_HOME
  try {
    process.env.XDG_STATE_HOME = root
    try {
      factory(pi)
    } finally {
      if (stateHome === undefined) delete process.env.XDG_STATE_HOME
      else process.env.XDG_STATE_HOME = stateHome
    }
    await handlers.get("session_start")?.({ type: "session_start" }, ctx)
    const tool = tools.get("agent_registry")
    assert.ok(tool)
    const claim = await tool.execute(
      "claim-fixture",
      {
        action: "claim",
        project: root,
        role: "driver-worker",
        mode: "operational",
      },
      undefined,
      undefined,
      {
        ...ctx,
        tools: [],
        executeTool: async () =>
          assert.fail("Unexpected nested tool invocation"),
      },
    )
    const details: unknown = claim.details
    assert.ok(typeof details === "object" && details !== null)
    assert.ok("outcome" in details && details.outcome === "claimed")
    assert.ok("lease" in details)
    const lease = details.lease
    assert.ok(typeof lease === "object" && lease !== null)
    assert.ok("id" in lease && typeof lease.id === "string")
    assert.ok("owner" in lease)
    const owner = lease.owner
    assert.ok(typeof owner === "object" && owner !== null)
    assert.ok("id" in owner && typeof owner.id === "string")
    const agentId = owner.id
    const leaseId = lease.id
    const cli = fileURLToPath(
      new URL("../remote-control/bridge-cli.ts", import.meta.url),
    )
    const enqueue = (key: string, text: string): string => {
      const output = execFileSync(
        process.execPath,
        [
          cli,
          "send",
          "--agent",
          agentId,
          "--requester",
          "fixture-sender",
          "--dedupe",
          key,
        ],
        {
          encoding: "utf8",
          input: text,
          env: { HOME: root, XDG_STATE_HOME: root },
        },
      )
      const id: unknown = JSON.parse(output).result.id
      if (typeof id !== "string") throw new Error("CLI returned no request ID")
      return id
    }
    const first = enqueue("first", "first targeted request")
    const second = enqueue("second", "second targeted request")
    await handlers.get("agent_settled")?.({ type: "agent_settled" }, ctx)
    assert.equal(displayed.length, 1)
    const receipts = await Promise.all(
      [first, second].map(id => Effect.runPromise(store.getRequest(id))),
    )
    assert.equal(
      receipts.filter(request => request.recipientReceivedAt !== undefined)
        .length,
      1,
    )
    assert.ok(
      displayed[0]?.includes(
        receipts.find(request => request.recipientReceivedAt !== undefined)
          ?.id ?? "no receipt",
      ),
    )

    const waiting = receipts.find(
      request => request.recipientReceivedAt === undefined,
    )
    if (!waiting) throw new Error("Second request was acknowledged prematurely")
    await handlers.get("agent_settled")?.({ type: "agent_settled" }, ctx)
    assert.equal(displayed.length, 2)
    assert.ok(displayed[1]?.includes(waiting.id))
    const received = await Effect.runPromise(store.getRequest(waiting.id))
    assert.equal(received.recipientLeaseId, leaseId)
    assert.ok(received.recipientReceivedAt !== undefined)

    const output = execFileSync(
      process.execPath,
      [cli, "result", "--id", waiting.id],
      {
        encoding: "utf8",
        env: { HOME: root, XDG_STATE_HOME: root },
      },
    )
    assert.deepEqual(JSON.parse(output).result, received)
  } finally {
    await handlers.get("session_shutdown")?.(
      { type: "session_shutdown", reason: "reload" },
      ctx,
    )
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
