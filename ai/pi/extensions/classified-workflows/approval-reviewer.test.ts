import assert from "node:assert/strict"
import test from "node:test"
import { createApprovalReviewer } from "./approval-reviewer.ts"

const fixture = () => {
  const calls: string[] = []
  let generation = 0
  const reviewer = createApprovalReviewer(async events => {
    const sessionId = String(++generation)
    return {
      ensureInitialized: async () => {},
      notify: method => {
        calls.push(method)
      },
      dispose: async () => {
        calls.push("dispose")
      },
      request: async (method, params) => {
        if (method === "session/new") {
          calls.push("new")
          return {
            sessionId,
            configOptions: [{ id: "model", currentValue: "gemini-4-neon" }],
          }
        }
        assert.equal(params.sessionId, sessionId)
        const text = (params.prompt as { text: string }[])[0]!.text
        calls.push(text)
        if (text === "unsafe") await events.onRequestPermission()
        await Promise.resolve()
        events.onSessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: sessionId + text },
          },
        })
        return { stopReason: "end_turn", usage: { totalTokens: 5 } }
      },
    }
  })
  return { reviewer, calls }
}

test("concurrent decisions share a session without mixing replies; shutdown releases it", async () => {
  const { reviewer, calls } = fixture()
  const { signal } = new AbortController()
  const results = await Promise.all([
    reviewer.review("first", signal),
    reviewer.review("second", signal),
  ])
  await reviewer.close()
  assert.deepEqual(
    results.map(r => r.output),
    ["1first", "1second"],
  )
  assert.deepEqual(calls, ["new", "first", "second", "dispose"])
  assert.equal((await reviewer.review("late", signal)).status, "blocked")
})

test("permission requests invalidate the session and cancelled queued decisions never dispatch", async () => {
  const { reviewer, calls } = fixture()
  const { signal } = new AbortController()
  const first = reviewer.review("unsafe", signal)
  const controller = new AbortController()
  const cancelled = reviewer.review("cancelled", controller.signal)
  controller.abort()
  assert.equal((await first).status, "blocked")
  assert.equal((await cancelled).status, "blocked")
  const result = await reviewer.review("next", signal)
  await reviewer.close()
  assert.equal(result.output, "2next")
  assert.deepEqual(calls, [
    "new",
    "unsafe",
    "session/cancel",
    "dispose",
    "new",
    "next",
    "dispose",
  ])
})
