import assert from "node:assert/strict"
import test from "node:test"
import { decisionAudit } from "./decision-audit.ts"
import { formatDecisionReason } from "./lifecycle.ts"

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
  assert.doesNotMatch(first, /private|invalid policy/)
  assert.match(first, /attempts: 0/)
  for (let i = 0; i < 100; i++) audit.begin("action", "", []).finish(decision)
  assert.equal(audit.inspect(id), undefined)
})
