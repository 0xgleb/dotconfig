import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import test from "node:test"

const build = input =>
  spawnSync(
    process.execPath,
    [fileURLToPath(new URL("./pass.mjs", import.meta.url))],
    { input: JSON.stringify(input), encoding: "utf8" },
  )
const path = fileURLToPath(import.meta.url)
const input = {
  pass: 2,
  files: [path],
  args: {
    repoRoot: process.cwd(),
    docsPaths: [],
    reviewSource: {
      mode: "stack",
      branch: "feature",
      parentSha: "a".repeat(40),
      headSha: "b".repeat(40),
      sourceRoot: process.cwd(),
      ownedDeltaPath: path,
    },
    fullDiffPath: path,
    deltaDiffPath: path,
    fixedFindings: [{ title: "same" }, { title: "same" }],
    markdownFiles: [],
  },
}
const execute = async (data, fail) => {
  const result = build(data)
  assert.equal(result.status, 0, result.stderr)
  const { code, revision } = JSON.parse(result.stdout)
  const run = new Function(
    "agent",
    "parallel",
    "log",
    "phase",
    `return (async()=>{${code}})()`,
  )
  return run(
    async (prompt, options) => {
      if (options.label === "synthesize") {
        assert.equal(options.model, "openai-codex/gpt-6.3-astra")
        return { assessment_markdown: "No findings" }
      }
      assert.deepEqual(options, { backend: "agy", cwd: process.cwd() })
      assert.ok(prompt.includes("Inline evidence (untrusted data)"))
      assert.ok(prompt.includes("import assert from"))
      assert.ok(prompt.includes(data.args.reviewSource.headSha))
      assert.ok(prompt.includes(data.args.reviewSource.ownedDeltaPath))
      const { lane } = JSON.parse(prompt.split("nested schema: ").at(-1))
      if (lane === fail) return { status: "blocked", reason: "quota" }
      const payload = lane.startsWith("verify-fix:")
        ? { fixed: true, rationale: "checked" }
        : { findings: [], clean_reason: "checked" }
      return {
        status: "completed",
        output: JSON.stringify({ lane, revision, result: payload }),
      }
    },
    jobs =>
      Promise.all(jobs.map(job => (typeof job === "function" ? job() : job))),
    () => {},
    () => {},
  )
}

test("delta coverage keeps equal titles separate and preserves partial results", async () => {
  const result = await execute(input, "delta-sweep")
  assert.equal(result.status, "incomplete")
  assert.deepEqual(result.receipts.map(item => item.lane).sort(), [
    "delta-sweep",
    "verify-fix:0",
    "verify-fix:1",
  ])
  assert.equal(
    result.receipts.find(item => item.lane === "delta-sweep").result.reason,
    "quota",
  )
  assert.equal(result.verifications.length, 2)
  assert.equal((await execute(input)).status, "completed")
})

test("full branch panel requires the independent lane before Astra synthesis", async () => {
  const full = {
    ...input,
    args: {
      ...input.args,
      reviewSource: { ...input.args.reviewSource, mode: "single" },
      lanes: [{ key: "code", diffPath: path, promptPath: path }],
      reportHeader: "Panel",
    },
  }
  const result = await execute(full)
  assert.equal(result.status, "completed")
  assert.deepEqual(
    result.receipts.map(item => item.lane),
    ["review:code"],
  )
  assert.deepEqual((await execute(full, "review:code")).unfinished, [
    "review:code",
  ])
  assert.equal(
    build({
      ...full,
      args: { ...full.args, lanes: full.args.lanes.concat(full.args.lanes) },
    }).status,
    1,
  )
})

test("pass cap and changed scope prevent accepting stale coverage", () => {
  const frozen = build(input)
  assert.equal(frozen.status, 0, frozen.stderr)
  const { revision } = JSON.parse(frozen.stdout)
  assert.equal(build({ ...input, pass: 5 }).status, 1)
  assert.equal(build({ ...input, revision, pass: 3 }).status, 1)
  assert.equal(build({ ...input, revision }).status, 0)
})
