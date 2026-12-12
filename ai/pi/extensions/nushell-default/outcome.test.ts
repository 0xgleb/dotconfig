import assert from "node:assert/strict"
import test from "node:test"
import { commandOutcome } from "./outcome.ts"

test("structured refusals keep the action visible and disclose details on expansion", () => {
  const summary = "Mark PR ready: The live check is missing."
  const full = `${summary}\n\nMissing evidence: a parent turn.\n\nNext step: inspect delivery.`
  const text = `Classifier remediation required: ${full}`
  const result = commandOutcome(true, text, false)
  assert.equal(Reflect.get(result, "summary"), summary)
  assert.equal(result.explanation, full)
})

test("restored execution failures retain the failure marker", () => {
  assert.equal(commandOutcome(true, "exit 1", false, undefined, 0).icon, "✖")
  assert.equal(commandOutcome(true, "exit 1", false).icon, "▲")
  assert.equal(
    commandOutcome(
      true,
      "Auto-classifier verdict: blocked",
      false,
      {
        blockedBeforeExecution: true,
      },
      10,
    ).icon,
    "▲",
  )
})

test("only identified refusals use verdict rendering", () => {
  assert.equal(
    commandOutcome(true, "plain historical error", false).refusal,
    false,
  )
  assert.equal(
    commandOutcome(true, "blocked", false, { blockedBeforeExecution: true })
      .refusal,
    true,
  )
  assert.equal(
    commandOutcome(
      true,
      "Auto-classifier verdict: literal",
      false,
      undefined,
      0,
    ).refusal,
    false,
  )
})

test("distinguishes policy refusal from command failure and success", () => {
  assert.deepEqual(
    commandOutcome(true, "Auto-classifier verdict: outside scope", false),
    { icon: "▲", explanation: "outside scope", refusal: true },
  )
  assert.equal(commandOutcome(true, "exit 2", true).icon, "✖")
  assert.equal(
    commandOutcome(true, "Auto-classifier verdict: refusal", true, {
      blockedBeforeExecution: true,
    }).icon,
    "▲",
  )
  assert.equal(
    commandOutcome(false, "Auto-classifier verdict: literal output", true).icon,
    "",
  )
})
