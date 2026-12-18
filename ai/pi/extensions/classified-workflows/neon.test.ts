import assert from "node:assert/strict"
import test from "node:test"
import { runNeon } from "./neon.ts"

test("missing thin client blocks before an ACP prompt", async () => {
  const result = await runNeon(
    "brief",
    new AbortController().signal,
    async () => {
      throw Object.assign(new Error("missing package"), {
        code: "ERR_MODULE_NOT_FOUND",
      })
    },
  )
  assert.equal(result.status, "blocked")
  assert.match(result.reason, /Pinned AGY client or binary unavailable/)
})

const turn = async (mode: string) => {
  const events: string[] = []
  const controller = new AbortController()
  const result = await runNeon(
    "public synthetic brief",
    controller.signal,
    async handlers => ({
      ensureInitialized: async () => {},
      notify: method => {
        events.push(method)
      },
      dispose: async () => {
        events.push("dispose")
      },
      request: async (method, params) => {
        events.push(method)
        if (method === "session/new")
          return {
            sessionId: "one",
            configOptions: [
              {
                id: "model",
                currentValue: "other",
                options: [{ value: "gemini-4-neon" }],
              },
            ],
          }
        if (method === "session/set_config_option")
          return {
            configOptions: [
              {
                id: "model",
                currentValue: mode === "wrong" ? "other" : params.value,
              },
            ],
          }
        if (mode === "quota") throw new Error("quota exhausted")
        if (mode === "cancel") controller.abort()
        if (mode === "permission") await handlers.onRequestPermission()
        if (mode === "tool")
          handlers.onSessionUpdate({
            sessionId: "one",
            update: { sessionUpdate: "tool_call" },
          })
        for (const text of ["A".repeat(3000), "end"])
          handlers.onSessionUpdate({
            sessionId: "one",
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text },
            },
          })
        return {
          stopReason: mode === "partial" ? "max_tokens" : "end_turn",
          usage: { totalTokens: 42 },
        }
      },
    }),
  )
  assert.equal(events.at(-1), "dispose")
  return { result, events }
}

test("only verified Neon can receive a prompt and return its complete answer", async () => {
  const { result } = await turn("success")
  assert.equal(result.status, "completed")
  assert.equal(result.output, "A".repeat(3000) + "end")
  assert.equal(result.usageTokens, 42)
  const wrong = await turn("wrong")
  assert.equal(wrong.result.status, "blocked")
  assert.ok(!wrong.events.includes("session/prompt"))
})

test("denials, tool calls, cancellation, quota and incomplete output never return success", async () => {
  for (const mode of ["permission", "tool", "cancel", "quota", "partial"]) {
    const { result, events } = await turn(mode)
    assert.notEqual(result.status, "completed")
    assert.equal(result.output, "")
    assert.equal(events.filter(method => method === "session/prompt").length, 1)
    if (mode === "cancel") assert.ok(events.includes("session/cancel"))
  }
})
