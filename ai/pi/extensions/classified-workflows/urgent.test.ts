import assert from "node:assert/strict"
import test from "node:test"
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent"
import type { GoalState } from "./goal.ts"
import { registerUrgent } from "./urgent.ts"
import { registerWorkIntake } from "../issue-tasks/intake.ts"

const fixture = () => {
  const commands = new Map<
    string,
    (args: string, ctx: ExtensionCommandContext) => Promise<void>
  >()
  const handlers = new Map<
    string,
    ((event: unknown, ctx: ExtensionCommandContext) => void)[]
  >()
  const entries: unknown[] = []
  const previous: GoalState = {
    status: "active",
    condition: "original",
    startedAt: 1,
    turns: 2,
    tokens: 30,
  }
  const state = {
    goal: previous as GoalState,
    allowed: true,
    idle: true,
    runs: 0,
  }
  const pi = {
    registerCommand: (
      name: string,
      command: {
        handler: typeof commands extends Map<string, infer T> ? T : never
      },
    ) => commands.set(name, command.handler),
    appendEntry: (customType: string, data: unknown) =>
      entries.push({ type: "custom", customType, data }),
    on: (
      name: string,
      fn: (event: unknown, ctx: ExtensionCommandContext) => void,
    ) => handlers.set(name, [...(handlers.get(name) ?? []), fn]),
    sendMessage: () => {},
    sendUserMessage: () => {},
  } as unknown as ExtensionAPI
  const notices: string[] = []
  const ctx = {
    sessionManager: { getBranch: () => entries },
    ui: { notify: (message: string) => notices.push(message) },
    isIdle: () => state.idle,
    hasPendingMessages: () => false,
    waitForIdle: async () => {
      state.idle = true
    },
  } as unknown as ExtensionCommandContext
  const urgent = registerUrgent(pi, {
    current: () => state.goal,
    admit: () => state.allowed,
    save: (goal, _ctx, run) => {
      state.goal = goal
      if (run) state.runs++
    },
  })
  registerWorkIntake(pi, () => true, urgent.active)
  const invoke = async (name: string, args: string) => {
    const command = commands.get(name)
    assert.ok(command)
    await command(args, ctx)
  }
  const settle = () =>
    handlers.get("agent_settled")?.forEach(fn => fn({ aborted: false }, ctx))
  const abort = () =>
    handlers.get("agent_settled")?.forEach(fn => fn({ aborted: true }, ctx))
  return { ctx, previous, urgent, state, invoke, settle, notices, abort }
}

for (const name of ["urgent", "asap"])
  for (const mode of ["research", "autonomous"])
    for (const status of ["cleared", "achieved"] as const) {
      test(`${name} preserves ${mode} and restores the previous goal when ${status}`, async () => {
        const { ctx, previous, urgent, state, invoke, settle, notices } =
          fixture()
        await invoke(
          "work",
          mode === "research"
            ? "research compare"
            : "autonomous 0xgleb/dotconfig",
        )
        state.idle = false
        await invoke(name, "temporary")
        assert.equal(state.goal.condition, "temporary")
        assert.equal(state.idle, true)
        settle()
        await invoke(name, "nested")
        assert.equal(state.goal.condition, "temporary")
        state.goal = {
          ...state.goal,
          status,
          finishedAt: Date.now(),
          lastReason: "end",
        }
        assert.equal(urgent.finish(ctx), true)
        assert.deepEqual(state.goal, previous)
        assert.equal(urgent.active(), false)
        assert.equal(state.runs, 1)
        await invoke("work", "status")
        assert.match(notices.at(-1) ?? "", new RegExp(mode))
      })
    }

test("aborting at the idle boundary cancels queued preemption", async () => {
  const { state, invoke, previous, abort } = fixture()
  state.idle = false
  const run = invoke("asap", "temporary")
  abort()
  await run
  assert.deepEqual(state.goal, previous)
  assert.equal(state.runs, 0)
})

test("a pause during the wait prevents urgent dispatch", async () => {
  const { state, invoke, previous } = fixture()
  state.idle = false
  const run = invoke("urgent", "temporary")
  state.allowed = false
  await run
  assert.deepEqual(state.goal, previous)
  assert.equal(state.runs, 0)
})
