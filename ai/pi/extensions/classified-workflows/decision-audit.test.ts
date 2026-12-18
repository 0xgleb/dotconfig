import assert from "node:assert/strict"
import test from "node:test"
import { decisionAudit } from "./decision-audit.ts"
import {
  formatDecisionReason,
  withheldExecutedToolResultPatch,
} from "./lifecycle.ts"

test("expanded refusals correlate to bounded, content-free decision metadata", () => {
  const audit = decisionAudit()
  const decision = {
    source: "deterministic",
    verdict: "block",
    reason: "private fixture",
  } as const
  const first = audit
    .begin("action", "invalid policy", ["private evidence"])
    .finish(decision)
  const id = first.split(" ")[0] ?? ""
  assert.ok(formatDecisionReason(decision).includes(id))
  assert.equal(audit.inspect(id), first)
  assert.equal(audit.inspect("missing-id"), undefined)
  assert.doesNotMatch(first, /private|invalid policy/)
  assert.match(first, /attempts: 0/)
  assert.match(first, /policy: unknown/)
  assert.match(first, /Evidence: none/)
  for (let i = 0; i < 100; i++) audit.begin("action", "", []).finish(decision)
  assert.equal(audit.inspect(id), undefined)
})

test("decision audit records attempts, zero vs unknown usage, namespaced models, evidence caps, and clear()", () => {
  const audit = decisionAudit()
  const hashFor = (i: number) => i.toString(16).padStart(16, "0")
  const evidence = Array.from({ length: 14 }, (_, i) => hashFor(i))
  const trace = audit.begin("tool-result", "0123456789abcdef", evidence)
  const firstAttempt = trace.attempt("openrouter/amazon/nova-2-lite-v1", "low")
  firstAttempt(0)
  const secondAttempt = trace.attempt("ollama/qwen3:32b", "medium")
  secondAttempt(undefined)
  const thirdAttempt = trace.attempt("bad model\nname", "invalid reasoning")
  thirdAttempt(42)
  const fourthAttempt = trace.attempt("provider/../escape", "low")
  fourthAttempt(-1)
  const fifthAttempt = trace.attempt("openai-codex/gpt-6.3-astra", "low")
  fifthAttempt(1.5)

  const decision = {
    source: "classifier",
    verdict: "block",
    reason: "sensitive output",
    rejection: {
      category: "prohibition",
      action: "read",
      missing: "redaction",
      resolution: "withhold",
      rule: "protected-result",
      evidence: [],
    },
  } as const
  const summary = trace.finish(decision)
  const id = summary.split(" ")[0] ?? ""

  assert.match(summary, /tool-result · classifier · block \(prohibition\)/)
  assert.match(summary, /attempts: 5 · policy: 0123456789abcdef/)
  assert.match(
    summary,
    /1\. openrouter\/amazon\/nova-2-lite-v1 low, usage: 0 tokens/,
  )
  assert.match(summary, /2\. ollama\/qwen3:32b medium, usage: unknown/)
  assert.match(summary, /3\. unknown low, usage: 42 tokens/)
  assert.match(summary, /4\. unknown low, usage: unknown/)
  assert.match(summary, /5\. openai-codex\/gpt-6\.3-astra low, usage: unknown/)
  assert.ok(!summary.includes(hashFor(0)))
  assert.ok(!summary.includes(hashFor(1)))
  assert.ok(summary.includes(hashFor(2)))
  assert.ok(summary.includes(hashFor(13)))

  const withheld = withheldExecutedToolResultPatch(
    false,
    decision.reason,
    decision,
  )
  assert.ok((withheld.content[0]?.text ?? "").includes(`Decision: ${id}`))
  assert.doesNotMatch(withheld.content[0]?.text ?? "", /sensitive output/)

  for (let i = 0; i < 6; i++)
    audit.begin("action", "0123456789abcdef", []).finish({
      source: "deterministic",
      verdict: "allow",
      reason: `allow-${i}`,
    })
  const latestFive = audit.inspect("") ?? ""
  assert.equal(latestFive.split("\n\n").length, 5)
  assert.ok(!latestFive.includes(id))

  audit.clear()
  assert.equal(audit.inspect(""), "")

  const inflight = audit.begin("action", "0123456789abcdef", [])
  audit.clear()
  const staleDecision = {
    source: "classifier",
    verdict: "block",
    reason: "aborted on shutdown",
  } as const
  const staleSummary = inflight.finish(staleDecision)
  const staleId = staleSummary.split(" ")[0] ?? ""
  assert.ok(formatDecisionReason(staleDecision).includes(staleId))
  assert.equal(audit.inspect(staleId), undefined)
  assert.equal(audit.inspect(""), "")
})
