import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

// Run with the unpacked pinned package's dist/lib/queue.js as the argument.
// Import the actual queue adapter, without loading the Telegram extension.
assert.ok(process.argv[2], "Pass the pinned package's dist/lib/queue.js")
const {
  buildTelegramAgentStartPlan,
  createTelegramAgentStartHook,
  executeTelegramQueueDispatchPlan,
  planNextTelegramQueueAction,
} = await import(pathToFileURL(resolve(process.argv[2])).href)

const noop = () => {}
test("an unrelated Pi start does not acknowledge a queued input", async () => {
  const queued = { kind: "prompt", content: "offline input A" }
  let items = [queued]
  let pending = true
  let acknowledged

  const onAgentStart = createTelegramAgentStartHook({
    setAbortHandler: noop,
    getQueuedItems: () => items,
    hasPendingDispatch: () => pending,
    hasActiveTurn: () => false,
    resetToolExecutions: noop,
    resetPendingModelSwitch: noop,
    setQueuedItems: next => {
      items = next
    },
    clearDispatchPending: () => {
      pending = false
    },
    setFoldQueuedPromptsIntoHistory: noop,
    setActiveTurn: noop,
    onPromptHandedOff: turn => {
      acknowledged = turn
    },
    createPreviewState: noop,
    startTypingLoop: noop,
    updateStatus: noop,
  })

  await onAgentStart({}, {}) // Unrelated Pi start: no receipt for A.
  assert.deepEqual(
    { items, pending, acknowledged },
    { items: [queued], pending: true, acknowledged: undefined },
    "an unrelated Pi start must not clear or acknowledge queued input A",
  )
})

test("a rejected submission keeps its journal row", () => {
  // The pending journal row must also survive synchronous host rejection.
  const calls = []
  executeTelegramQueueDispatchPlan(
    { kind: "prompt", item: { chatId: 1, content: "offline input B" } },
    {
      onPromptDispatchStart: noop,
      commitPromptDispatch: () => {
        calls.push("ack")
        return true
      },
      sendUserMessage: () => {
        calls.push("submit")
        throw new Error("offline Pi rejection")
      },
      onPromptDispatchFailure: () => calls.push("failed"),
    },
  )
  assert.deepEqual(
    calls,
    ["submit", "failed"],
    "a failed Pi submission must not acknowledge the journal row",
  )
})

test("only the exact started submission becomes the active Telegram turn", () => {
  const item = { kind: "prompt", content: "offline confirmed input" }
  const unrelated = { kind: "prompt", content: item.content }
  const start = head =>
    buildTelegramAgentStartPlan({
      queuedItems: [head],
      hasPendingDispatch: true,
      hasActiveTurn: false,
    })
  let report
  executeTelegramQueueDispatchPlan(
    { kind: "prompt", item },
    {
      onPromptDispatchStart: noop,
      sendUserMessage: (_content, options) => {
        report = options.onDisposition
      },
      onPromptDispatchFailure: assert.fail,
    },
  )
  assert.equal(start(item).activeTurn, undefined)
  report("started")
  assert.equal(start(unrelated).activeTurn, undefined)
  assert.equal(start(item).activeTurn, item)
  assert.equal(start(item).activeTurn, undefined, "receipt is consumed once")
})

test("a host rejection keeps the same item pending without a repeat attempt", () => {
  const item = {
    kind: "prompt",
    queueLane: "default",
    content: "offline rejected input",
  }
  const notices = []
  let report
  executeTelegramQueueDispatchPlan(
    { kind: "prompt", item },
    {
      onPromptDispatchStart: noop,
      sendUserMessage: (_content, options) => {
        report = options.onDisposition
      },
      onPromptDispatchFailure: message => notices.push(message),
    },
  )
  report("rejected")
  const queuedItems = [item]
  assert.equal(planNextTelegramQueueAction(queuedItems, true).kind, "none")
  const plan = buildTelegramAgentStartPlan({
    queuedItems,
    hasPendingDispatch: true,
    hasActiveTurn: false,
  })
  assert.equal(plan.activeTurn, undefined)
  assert.deepEqual(plan.remainingItems, queuedItems)
  assert.equal(notices.length, 1)
})

// Optionally test the patched method with Pi's prompt boundary stubbed out.
const hostSource = process.argv[3]
if (hostSource) {
  test("Pi reports rejection and start for the exact extension submission", async () => {
    const source = readFileSync(hostSource, "utf8")
    const start = source.indexOf("\tasync sendUserMessage(")
    const end = source.indexOf("\n\t/**", start)
    assert.ok(start >= 0 && end > start)
    const js = stripTypeScriptTypes(
      "class TestHost { " + source.slice(start, end) + " }",
    )
    const method = new Function(
      js + "; return TestHost.prototype.sendUserMessage;",
    )()
    const outcomes = []
    const observer = {
      onDisposition: disposition => outcomes.push(disposition),
    }
    await assert.rejects(
      method.call(
        {
          prompt(text, options) {
            assert.equal(text, "first")
            assert.equal(options.source, "extension")
            throw new Error("preflight rejection")
          },
        },
        "first",
        observer,
      ),
      /preflight rejection/,
    )
    await method.call(
      {
        prompt(text, options) {
          assert.equal(text, "second")
          assert.equal(options.source, "extension")
          options.preflightResult("started")
        },
      },
      "second",
      observer,
    )
    assert.deepEqual(outcomes, ["rejected", "started"])
  })
}
