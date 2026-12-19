import assert from "node:assert/strict"
import test from "node:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { randomUUID } from "node:crypto"
import { Effect, Option, Schema } from "effect"
import { registerTaskContinuation } from "./continuation.ts"
import { nativeNextResult } from "./test-fixtures/next-result.ts"
import { TaskIdSchema } from "./model.ts"
import type { TaskStore } from "./store.ts"

const fixture = async () => {
  const { issue, args, details } = await nativeNextResult()
  const entries: unknown[] = [
    {
      type: "message",
      message: {
        role: "assistant",
        content: [
          { type: "toolCall", id: "pick", name: "task", arguments: args },
        ],
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "task",
        toolCallId: "pick",
        details,
      },
    },
  ]
  const id = Schema.decodeSync(TaskIdSchema)(randomUUID())
  const dependency = Schema.decodeSync(TaskIdSchema)(randomUUID())
  const task = { id, text: "Plan step", status: "todo" as const }
  const state = {
    approved: true,
    pending: false,
    blocked: false,
    interrupt: false,
  }
  const store: TaskStore = {
    apply: () => assert.fail("continuation does not grant write authority"),
    readManyTasks: () => assert.fail(),
    readProgress: () => assert.fail(),
    readTasks: () =>
      Effect.succeed(
        Option.some({ issue, revision: 1, tasks: [task], next: null }),
      ),
    readTask: (_, key) =>
      Effect.sync(() => {
        if (state.interrupt) state.pending = true
        return Option.some({
          issue,
          revision: 1,
          task: { ...task, id: key },
          dependsOn:
            state.blocked && key === id ? [{ issue, id: dependency }] : [],
        })
      }),
  }
  const handlers = new Map<
    string,
    (
      e: unknown,
      c: unknown,
    ) => Promise<{ continue: boolean; entries: unknown[] } | undefined>
  >()
  const pi = { on: handlers.set.bind(handlers) } as unknown as ExtensionAPI
  registerTaskContinuation(pi, {
    store: () => store,
    admit: () => state.approved,
  })
  const settle = () =>
    handlers.get("agent_before_settle")?.(
      {
        outcome: "completed",
        entries: [],
        continue: false,
        context: { pendingMessages: [], canContinue: true },
      },
      {
        sessionManager: { getBranch: () => entries },
        hasPendingMessages: () => state.pending,
      },
    )
  return { id, entries, state, settle }
}

test("a verified pickup continues an approved step only once on the branch", async () => {
  const { id, entries, settle } = await fixture()
  const result = await settle()
  assert.ok(result?.continue)
  assert.match(JSON.stringify(result.entries), new RegExp(id))
  entries.push(...result.entries)
  assert.equal(await settle(), undefined)
})

test("no dispatch without approval, with unmet dependencies, or when interrupted during reads", async () => {
  for (const patch of [
    { approved: false },
    { blocked: true },
    { pending: true },
    { interrupt: true },
  ]) {
    const { state, settle } = await fixture()
    Object.assign(state, patch)
    assert.equal(await settle(), undefined)
  }
})
