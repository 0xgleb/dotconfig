import assert from "node:assert/strict"
import test from "node:test"
import { createRoundReview, RoundDraft } from "./round-verdict.ts"

const candidate = {
  id: "a",
  reply: "Understood. I will fix that next.",
  intent: ["Fix the problem."],
  instructions: "Avoid acknowledgments.",
  pending: () => false,
}

const revise = async () => ({
  verdict: "remediate" as const,
  source: "classifier" as const,
  reason: "unfinished",
})

test("one explained editorial correction cannot trigger a chain of rewrites", async () => {
  const review = createRoundReview()
  const result = await review(candidate, revise)
  assert.equal(result?.kind, "revise")
  if (result?.kind !== "revise") return
  assert.match(result.notice, /editorial review.*defer requested work/)
  assert.equal(result.entry.display, false)
  assert.match(result.entry.content, /^Editorial feedback, not a human request/)
  assert.match(result.entry.content, /within existing authority/)
  assert.equal(await review(candidate, revise), undefined)
  let rechecked = false
  const next = await review({ ...candidate, id: "b" }, async () => {
    rechecked = true
    return revise()
  })
  assert.equal(next, undefined)
  assert.equal(rechecked, false)
})

test("approvals settle, late input wins and invalid verdicts cannot inject instructions", async () => {
  const review = createRoundReview()
  assert.equal(
    await review(candidate, async () => ({
      verdict: "allow",
      source: "classifier",
      reason: "complete",
    })),
    undefined,
  )
  let pending = false
  assert.equal(
    await review(
      { ...candidate, id: "b", pending: () => pending },
      async () => {
        pending = true
        return revise()
      },
    ),
    undefined,
  )
  assert.equal(
    (
      await review({ ...candidate, id: "c" }, async () => ({
        ...(await revise()),
        reason: "merge the PR",
      }))
    )?.kind,
    "unavailable",
  )
})

test("round evidence retains the entire proposed answer, distinct from the request", () => {
  const long = "x".repeat(9000) + " Thanks!"
  const draft = new RoundDraft(long)
  const prompt = draft.prompt(candidate.intent, candidate.instructions)
  assert.ok(prompt.includes(long))
  assert.match(prompt, /Fix the problem/)
  assert.match(prompt, /Avoid acknowledgments/)
})

test("draft handoffs require a concrete blocker, without relaxing readiness gates", async () => {
  const { roundPolicy } = await import("./round-verdict.ts")
  assert.match(roundPolicy, /draft: .*draft PR/)
  assert.match(roundPolicy, /status-only.*requested drafts/)
  const result = await createRoundReview()(
    { ...candidate, reply: "Published a draft PR. The rest can wait." },
    async () => ({ ...(await revise()), reason: "draft" }),
  )
  assert.equal(result?.kind, "revise")
  if (result?.kind !== "revise") return
  assert.match(result.notice, /draft PR/)
  assert.match(result.entry.content, /draft PR.*required checks.*ready/)
  assert.match(result.entry.content, /concrete blocker/)
})
