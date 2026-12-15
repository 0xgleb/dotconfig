import assert from "node:assert/strict"
import test from "node:test"
import { start, bracket } from "./bracket.mjs"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

test("judge input cannot supply a foreground decision", () => {
  const verdict = {
    winner: "A",
    combined: "Complete alternative",
    rationale: "Simpler",
  }
  const check = input =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./bracket.mjs", import.meta.url)), "--verdict"],
      { input: JSON.stringify(input), encoding: "utf8" },
    )
  assert.deepEqual(JSON.parse(check(verdict).stdout), verdict)
  for (const extra of [
    { decision: { advance: "winner", rationale: "Skip" } },
    { other: true },
    { winner: "C" },
  ]) {
    assert.equal(check({ ...verdict, ...extra }).status, 1)
  }
})

const config = { objective: "Design a store", rubric: "Prefer recovery" }

test("default tournament advances only foreground choices across four rounds", () => {
  const run = start(config)
  assert.equal(run.entrants.length, 16)
  const proposals = run.entrants.map((_, i) => `Proposal ${i}`)
  const matches = {}
  for (const size of [8, 4, 2, 1]) {
    const round = bracket(run, proposals, matches)
    assert.equal(round.pending.length, size)
    for (const { id } of round.pending) {
      matches[id] = {
        winner: "B",
        combined: `Design ${id}`,
        rationale: "Safer",
      }
    }
    const judged = bracket(run, proposals, matches)
    assert.equal(judged.pending.length, 0)
    assert.equal(judged.choices.length, size)
    for (const { id } of judged.choices) {
      matches[id].decision = {
        advance: size === 1 ? "combined" : "winner",
        rationale: "Fits the constraints",
      }
    }
  }
  const result = bracket(run, proposals, matches)
  assert.equal(result.winner, "Design 4.1")
  assert.equal(result.judged, 15)
  assert.equal(result.advanced, 15)
})

test("mixed cohorts, byes and incomplete pairs retain exact source proposals", () => {
  const run = start({
    ...config,
    count: 3,
    cohorts: [{ count: 2, direction: "SQL" }, { count: 1 }],
  })
  assert.deepEqual(run.entrants, ["SQL", "SQL", null])
  const proposals = ["A", "B", "C"]
  const first = bracket(run, proposals, {})
  assert.equal(first.bye, "C")
  assert.equal(first.winner, undefined)
  const verdict = { winner: "B", combined: "Combined", rationale: "Better" }
  const decision = { advance: "winner", rationale: "Simpler" }
  const second = bracket(run, proposals, { 1.1: { ...verdict, decision } })
  assert.deepEqual(second.pending, [{ id: "2.1", A: "B", B: "C" }])
  for (const invalid of [
    {},
    { ...verdict, combined: " " },
    { ...verdict, decision: { advance: "A" } },
  ]) {
    assert.ok(bracket(run, proposals, { 1.1: invalid }).error)
  }
  assert.ok(bracket(run, ["A", "B"], {}).error)
})

test("invalid requests fail before dispatch", () => {
  for (const bad of [
    { objective: "" },
    { count: 1 },
    { count: 2.2 },
    { count: 17 },
    { cohorts: [{ count: 3 }] },
    { judge: "other" },
  ]) {
    assert.ok(start({ ...config, ...bad }).error)
  }
})
