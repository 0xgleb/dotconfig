import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const skill = readFileSync(
  new URL("../skills/review-loop/neon.md", import.meta.url),
  "utf8",
)

const review = async (reply: unknown) => {
  const source = skill.match(/```javascript\n(const neonLane = [\s\S]*?)\n```/)
  assert.ok(source)
  const revision = "a".repeat(64)
  const calls: unknown[] = []
  const run = new Function(
    "agent",
    "log",
    "revision",
    `${source[1]}\nreturn neonLane("Read the patch", {
      label: "review:code", cwd: "/repo", schema: {
        type: "object", required: ["findings"], properties: {
          findings: { type: "array", items: {type: "string"} }
        }
      }
    }, revision)`,
  )
  const result = await run(
    async (prompt: string, options: unknown) => {
      assert.match(prompt, new RegExp(revision))
      calls.push(options)
      return reply
    },
    () => {},
    revision,
  )
  assert.deepEqual(calls, [{ backend: "agy", cwd: "/repo" }])
  return result
}

const completed = (body: unknown) => ({
  status: "completed",
  output: JSON.stringify(body),
  usageTokens: 20,
})

const receipt = {
  revision: "a".repeat(64),
  lane: "review:code",
  result: { findings: [], clean_reason: "Checked both transitions" },
}

test("Neon returns the panel payload only for the requested lane and revision", async () => {
  assert.deepEqual(await review(completed(receipt)), receipt.result)
  for (const reply of [
    completed({ ...receipt, revision: "b".repeat(64) }),
    completed({ ...receipt, lane: "other" }),
    completed({ ...receipt, result: { findings: [42] } }),
    completed({ ...receipt, result: { findings: [] } }),
    completed({
      ...receipt,
      result: { findings: [], reviewer_error: "unread" },
    }),
    { status: "completed", output: "{" },
    { status: "blocked", reason: "quota" },
  ]) {
    const result = await review(reply)
    assert.equal(result.status, "blocked")
    assert.ok(result.reason)
  }
})
