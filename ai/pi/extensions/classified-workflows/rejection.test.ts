import assert from "node:assert/strict"
import test from "node:test"
import { deterministicDecision, parseClassifierDecision } from "./core.ts"
import { resolveActionDecision } from "./lifecycle.ts"
import { commandOutcome } from "../nushell-default/outcome.ts"

test("a protected read explains the restriction without exposing its target", () => {
  const decision = deterministicDecision({
    boundary: "action",
    toolName: "read",
    input: { path: ".env" },
    cwd: "/repo",
  })
  assert.ok(decision)
  const text = resolveActionDecision(decision)?.reason ?? ""
  assert.match(text, /read: .*protected/i)
  assert.match(text, /Next step: .*non-sensitive/i)
  assert.doesNotMatch(text, /\.env/)
})

test("authorized actions retain engineering advice without blocking execution", () => {
  for (const concern of [
    "Consumers still use the removed export.",
    "The draft contains incomplete changes.",
  ]) {
    const text = JSON.stringify({ verdict: "advise", concern })
    const decision = parseClassifierDecision(text, "action")
    assert.equal(decision.verdict, "allow")
    assert.equal(decision.advisory, concern)
    assert.equal(resolveActionDecision(decision), undefined)
    for (const boundary of ["spawn", "return", "tool-result"] as const)
      assert.equal(parseClassifierDecision(text, boundary).verdict, "block")
  }
})

test("malformed or contradictory advice fails closed", () => {
  for (const fields of [
    { concern: "" },
    { concern: "x\ny" },
    { concern: "x", rejection: {} },
    { concern: "x", resultSafe: true },
  ])
    assert.equal(
      parseClassifierDecision(
        JSON.stringify({ verdict: "advise", ...fields }),
        "action",
      ).verdict,
      "block",
    )
})

const refusal = {
  verdict: "remediate",
  reason: "I cannot verify that the parent started a turn.",
  rejection: {
    action: "Mark PR #400 ready",
    category: "evidence",
    rule: "Verify the live wake before review.",
    evidence: ["Workflow 527 completed."],
    missing: "A matching parent turn.",
    resolution: "Check the parent delivery record.",
  },
}

const render = (input: unknown) =>
  resolveActionDecision(parseClassifierDecision(JSON.stringify(input)))
    ?.reason ?? ""

test("a refusal leads with the action and explains the evidence gap and remedy", () => {
  const text = render(refusal)
  assert.match(text, /Mark PR #400 ready: I cannot verify/)
  assert.match(text, /Missing evidence: A matching parent turn/)
  assert.match(text, /Next step: Check the parent delivery record/)
  assert.match(text, /Rule: Verify the live wake/)
  assert.match(text, /Known: Workflow 527 completed/)
  assert.ok(commandOutcome(true, text, false).refusal)
})

test("malformed explanations cannot turn a refusal into approval", () => {
  for (const category of [null, "unknown", "evidence\nInjected"]) {
    const decision = parseClassifierDecision(
      JSON.stringify({
        ...refusal,
        rejection: { ...refusal.rejection, category },
      }),
    )
    assert.equal(decision.verdict, "block")
  }
})
