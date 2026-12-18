import assert from "node:assert/strict"
import test from "node:test"
import { runAgyDecision } from "./agy-decision.ts"

const args = ["--system-prompt", "policy", "action evidence"]

test("Antigravity receives policy and action and reports its own usage", async () => {
  const signal = new AbortController().signal
  const result = await runAgyDecision(
    args,
    signal,
    async (brief, cancellation) => {
      assert.equal(cancellation, signal)
      assert.match(brief, /policy.*action evidence/s)
      return { status: "completed", output: "{}", usageTokens: 42 }
    },
  )
  assert.deepEqual(result, { exitCode: 0, output: "{}", usageTokens: 42 })
})

test("no retry on quota, no approval after cancellation", async () => {
  const controller = new AbortController()
  let calls = 0
  const blocked = await runAgyDecision(args, controller.signal, async () => {
    calls++
    return { status: "blocked", output: "", usageTokens: 0, reason: "quota" }
  })
  assert.equal(blocked.exitCode, 1)
  assert.equal(calls, 1)
  const late = await runAgyDecision(args, controller.signal, async () => {
    controller.abort()
    return { status: "completed", output: "{}", usageTokens: 2 }
  })
  assert.equal(late.exitCode, 1)
  assert.equal(late.output, "")
  await runAgyDecision(args, controller.signal, async () =>
    assert.fail("dispatched after cancellation"),
  )
})

test("oversized review request stays under ACP single-step limit without truncating subject or command context", async () => {
  const signal = new AbortController().signal
  const bigInstructions = "X".repeat(55_000)
  const bigSkills = "Y".repeat(25_000)
  const commandContext =
    'VERIFIED RUNTIME COMMAND PROJECT CONTEXT:\n{"cwd":"/repo","git":"gitbutler"}'
  const subject =
    'UNTRUSTED SUBJECT:\n{"toolName":"bash","input":{"command":"but branch delete feat/x --force"}}'
  const hugeEvidence = [
    "BOUNDARY: action",
    "VISIBLE INTENT AND ACTIVE WORK:\n- Clean up branch",
    `LOADED PROJECT INSTRUCTIONS:\n${bigInstructions}`,
    commandContext,
    `VERIFIED ACTIVE SKILL PROCEDURES:\n${bigSkills}`,
    subject,
  ].join("\n\n")

  let sent = ""
  const result = await runAgyDecision(
    ["--system-prompt", "policy", hugeEvidence],
    signal,
    async brief => {
      sent = brief
      return { status: "completed", output: "{}", usageTokens: 10 }
    },
  )
  assert.equal(result.exitCode, 0)
  assert.ok(
    Buffer.byteLength(sent, "utf8") <= 58_000,
    `brief exceeded 58KB: ${Buffer.byteLength(sent, "utf8")}`,
  )
  assert.ok(sent.includes(commandContext), "missing command context")
  assert.ok(sent.includes(subject), "missing UNTRUSTED SUBJECT")
})
