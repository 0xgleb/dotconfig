import assert from "node:assert/strict"
import test from "node:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import workflows from "./index.ts"
import type { GoalState } from "./goal.ts"

test("registered goal hooks consume only matching interactive replies once", async t => {
  const hooks = new Map<
    string,
    Array<(event: unknown, ctx: unknown) => unknown>
  >()
  const entries: Array<{ type: string; customType: string; data: unknown }> = []
  const replies: string[] = []
  const wakes: unknown[] = []
  const noop = () => {}
  let goalCommand:
    ((args: string, context: unknown) => Promise<void>) | undefined
  let status: string | undefined
  const pi = {
    on(name: string, fn: (event: unknown, ctx: unknown) => unknown) {
      hooks.set(name, [...(hooks.get(name) ?? []), fn])
    },
    events: { on: noop, emit: noop },
    registerFlag: noop,
    getFlag: () => undefined,
    registerTool: noop,
    registerCommand(name: string, command: { handler: typeof goalCommand }) {
      if (name === "goal") goalCommand = command.handler
    },
    registerMessageRenderer: noop,
    registerEntryRenderer: noop,
    getActiveTools: () => ["read"],
    appendEntry(customType: string, data: unknown) {
      entries.push({ type: "custom", customType, data })
    },
    sendMessage(_: unknown, options?: { triggerTurn?: boolean }) {
      if (options?.triggerTurn) wakes.push(options)
    },
  }
  const ctx = {
    cwd: process.cwd(),
    mode: "sdk",
    isIdle: () => true,
    hasPendingMessages: () => false,
    hasUI: false,
    ui: {
      setStatus(key: string, value?: string) {
        if (key === "pi-goal") status = value
      },
      setWidget: noop,
      notify: noop,
    },
    sessionManager: {
      getBranch: () => entries,
      getEntries: () => entries,
      getSessionId: () => "goal-test",
    },
  }
  const emit = async (name: string, event: unknown) => {
    for (const handler of hooks.get(name) ?? []) await handler(event, ctx)
  }
  workflows(
    pi as unknown as ExtensionAPI,
    guard => t.after(() => guard.dispose()),
    async (_goal, _history, _ctx, _owner, reply) => {
      replies.push(reply?.text ?? "automatic")
      return {
        status: "valid",
        met: false,
        reason: "Work remains",
        ...(reply?.text === "yes" ? { resume: true as const } : {}),
      }
    },
  )
  const held: GoalState = {
    status: "active",
    condition: "Enable topics",
    held: true,
    lastReason: "Awaiting approval",
    startedAt: 1,
    turns: 3,
    tokens: 20,
    followUpReserved: true,
  }
  pi.appendEntry("classified-workflows.goal", held)
  await emit("session_start", { reason: "reload" })
  assert.match(status ?? "", /held.*\/goal resume/)
  for (const [source, text] of [
    ["interactive", "What is the weather?"],
    ["extension", "yes"],
    ["interactive", "yes"],
  ]) {
    await emit("input", { source, text })
    await emit("agent_end", { messages: [] })
    await emit("agent_settled", {})
    await emit("agent_settled", {})
  }
  assert.deepEqual(replies, ["What is the weather?", "yes"])
  assert.equal(wakes.length, 1)
  const saved = entries.filter(
    e => e.customType === "classified-workflows.goal",
  )
  assert.equal(saved.length, 2)
  assert.deepEqual(saved.at(-1)?.data, {
    status: "active",
    condition: held.condition,
    startedAt: 1,
    turns: 4,
    tokens: 20,
    followUpReserved: true,
    lastReason: "Work remains",
  })
  await emit("agent_end", { messages: [] })
  await emit("agent_settled", {})
  await emit("session_start", { reason: "reload" })
  assert.ok(goalCommand)
  await goalCommand("resume", ctx)
  await goalCommand("resume", ctx)
  assert.equal(wakes.length, 2)
  assert.deepEqual(
    entries.findLast(e => e.customType === "classified-workflows.goal")?.data,
    {
      status: "active",
      condition: held.condition,
      startedAt: 1,
      turns: 5,
      tokens: 20,
    },
  )
})
