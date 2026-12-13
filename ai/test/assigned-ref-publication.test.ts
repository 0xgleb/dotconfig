import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const policy = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\s+/g, " ")

test("a multi-ref preview permits only the already assigned ref under normal protections", () => {
  const classifier = policy("../pi/prompts/classifier-policy.md")
  const fallback = classifier.match(
    /For the GitButler skill's assigned-ref fallback.*?branch protections\./,
  )?.[0]
  assert.ok(fallback)
  assert.match(fallback, /unrelated refs/)
  assert.match(fallback, /only the assigned ref/)
  assert.match(fallback, /fast-forward/)
  assert.match(fallback, /normal hooks/)
  assert.match(fallback, /without another backend approval/)
  assert.match(fallback, /changed remote tip.*reconciliation/)
  assert.match(
    fallback,
    /Verify the published tip.*return immediately.*GitButler/,
  )
})

test("the GitButler skill override binds necessary rewrites to the observed tip", () => {
  const rules = policy("../../GLOBAL_AGENTS.md")
  const fallback = rules.match(
    /Assigned-ref publication exception:.*?bare `but push`\)\./,
  )?.[0]
  assert.ok(fallback)
  assert.match(fallback, /GitButler skill/)
  assert.match(fallback, /outgoing commit, scoped diff and live remote tip/)
  assert.match(fallback, /--force-with-lease=<ref>:<observed-tip>/)
  assert.match(fallback, /remote moved, reconcile before pushing/)
})
