import assert from "node:assert/strict"
import test from "node:test"
import { start, bracket } from "./bracket.ts"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { readFileSync } from "node:fs"

test("judge input cannot supply a foreground decision", () => {
  const verdict = {
    winner: "A",
    combined: "Complete alternative",
    rationale: "Simpler",
  }
  const check = (input: unknown) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./bracket.ts", import.meta.url)), "--verdict"],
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

test("batch preserves a supplied original length and distinguishes identical open briefs", async () => {
  const skill = readFileSync(new URL("./SKILL.md", import.meta.url), "utf8")
  const code = skill.match(/```javascript\n([\s\S]+?)\n```/)?.[1]
  assert.ok(code)
  const run = new Function(
    "jobs",
    "agent",
    "parallel",
    "phase",
    "route",
    "phaseLabel",
    "cwd",
    code,
  ) as (
    jobs: readonly { id: string; brief: string; tag: string }[],
    agent: (prompt: string) => Promise<{
      status: string
      output: string
      outputCharacters: number
    }>,
    parallel: (jobs: readonly (() => Promise<unknown>)[]) => Promise<unknown[]>,
    phase: () => void,
    route: string,
    phaseLabel: string,
    cwd: string,
  ) => Promise<{ reply: { outputCharacters: number } }[]>
  const prompts: string[] = []
  const results = await run(
    ["slot1", "slot2"].map((id, index) => ({
      id,
      brief: "Design a store",
      tag: `opaque-${index}`,
    })),
    async prompt => {
      prompts.push(prompt)
      return { status: "completed", output: "partial", outputCharacters: 3000 }
    },
    jobs => Promise.all(jobs.map(job => job())),
    () => {},
    "astra",
    "Generate",
    "/repo",
  )
  assert.notEqual(prompts[0], prompts[1])
  assert.ok(prompts.every(prompt => !prompt.includes("slot")))
  assert.ok(results.every(result => result.reply.outputCharacters === 3000))
})

test("recovery preserves full returns and never awards a truncated or missing match", () => {
  const recover = (data: unknown) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL("./bracket.ts", import.meta.url)), "--recover"],
      { input: JSON.stringify(data), encoding: "utf8" },
    )
  const output = "A".repeat(3200)
  const input = {
    ids: ["1.1", "1.2", "1.3", "1.4"],
    results: [
      { id: "1.3", reply: { status: "blocked", output: "", reason: "quota" } },
      {
        id: "1.1",
        reply: { status: "completed", output, outputCharacters: output.length },
      },
      {
        id: "1.2",
        reply: {
          status: "completed",
          retainedOutput: output.slice(0, 2000),
          outputCharacters: output.length,
        },
      },
    ],
  }
  const result = recover(input)
  assert.equal(result.status, 0)
  assert.deepEqual(JSON.parse(result.stdout), {
    complete: [{ id: "1.1", output }],
    unfinished: [
      { id: "1.2", reason: "Incomplete output" },
      { id: "1.3", reason: "quota" },
      { id: "1.4", reason: "Missing return" },
    ],
  })
  for (const extra of [input.results[1], { id: "2.1" }]) {
    assert.equal(
      recover({ ...input, results: [...input.results, extra] }).status,
      1,
    )
  }
})

test("default tournament advances only foreground choices across four rounds", () => {
  const run = start(config)
  assert.ok(!run.error)
  assert.equal(run.entrants.length, 16)
  const proposals = run.entrants.map((_, i) => `Proposal ${i}`)
  const matches: Record<string, Record<string, unknown>> = {}
  for (const size of [8, 4, 2, 1]) {
    const round = bracket(run, proposals, matches)
    assert.ok(!round.error && "pending" in round && round.pending)
    assert.equal(round.pending.length, size)
    for (const { id } of round.pending) {
      matches[id] = {
        winner: "B",
        combined: `Design ${id}`,
        rationale: "Safer",
      }
    }
    const judged = bracket(run, proposals, matches)
    assert.ok(!judged.error && "choices" in judged && judged.choices)
    assert.equal(judged.pending.length, 0)
    assert.equal(judged.choices.length, size)
    for (const { id } of judged.choices) {
      matches[id]!.decision = {
        advance: size === 1 ? "combined" : "winner",
        rationale: "Fits the constraints",
      }
    }
  }
  const result = bracket(run, proposals, matches)
  assert.ok(!result.error && "winner" in result)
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
  assert.ok(!run.error)
  assert.deepEqual(run.entrants, ["SQL", "SQL", null])
  const proposals = ["A", "B", "C"]
  const first = bracket(run, proposals, {})
  assert.ok(!first.error && "bye" in first)
  assert.equal(first.bye, "C")
  assert.equal(first.winner, undefined)
  const verdict = { winner: "B", combined: "Combined", rationale: "Better" }
  const decision = { advance: "winner", rationale: "Simpler" }
  const second = bracket(run, proposals, { 1.1: { ...verdict, decision } })
  assert.ok(!second.error && "pending" in second)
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
