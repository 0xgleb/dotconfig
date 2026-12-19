import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const source = readFileSync(
  new URL("../skills/audit/SKILL.md", import.meta.url),
  "utf8",
).replace(/\s+/gu, " ")

test("audit uses GitHub and topology-aware version control", () => {
  assert.ok(source.includes("Use GitHub issues with problem-only descriptions"))
  assert.ok(
    source.includes('if [ "$repo_root" != "$main_root" ]; then tool=git'),
  )
  assert.ok(source.includes("without probing `but`"))
})

test("audit preserves per-finding approval and gates readiness on local checks", () => {
  assert.ok(
    source.includes("one issue per finding with a problem-only description"),
  )
  assert.match(
    source,
    /Show each\s+exact draft and obtain confirmation before creating it/,
  )
  assert.ok(
    source.includes(
      "Confirm new publication scope before creating branches/PRs",
    ),
  )
  assert.ok(source.includes("self-assigned draft PR"))
  assert.ok(source.includes("Never wait for remote CI"))
  assert.ok(source.includes("local checks keep the PR draft"))
  assert.ok(source.includes("never merge or override branch protection"))
  assert.ok(
    source.includes(
      "Clean tree after the directory-ignore preflight; never leak unrelated changes",
    ),
  )
})
