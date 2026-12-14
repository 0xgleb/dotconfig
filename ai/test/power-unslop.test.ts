import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"

const skillPath = new URL("../skills/power-unslop/SKILL.md", import.meta.url)

test("power-unslop is available as a shared, purpose-aware agent skill", () => {
  assert.ok(existsSync(skillPath), "the requested shared skill must exist")
  const skill = readFileSync(skillPath, "utf8")
  assert.match(skill, /^---\nname: power-unslop\n/)
  assert.match(skill, /explicit goal controls/i)
  for (const context of [
    "Telegram report",
    "Spec",
    "Question to the user",
    "CV",
    "Cover letter",
  ]) {
    assert.ok(skill.includes(context), `missing context: ${context}`)
  }
  for (const localCritic of [
    "positioning.md",
    "value.md",
    "terms.md",
    "contracts.md",
    "layout.md",
    "discovery.md",
    "channel.md",
  ]) {
    assert.ok(
      existsSync(
        new URL(`../skills/power-unslop/${localCritic}`, import.meta.url),
      ),
      `missing critic file: ${localCritic}`,
    )
  }
  assert.match(skill, /critique-only requests.*then stop/is)
  assert.match(skill, /fresh critics/i)
  assert.match(skill, /criticism, not replacement prose/i)
  assert.match(skill, /current artifact.*reviewed hash/is)
  assert.match(skill, /Do not rewrite stakeholder text/i)
})
