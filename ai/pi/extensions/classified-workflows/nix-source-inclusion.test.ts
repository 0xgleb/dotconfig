import assert from "node:assert/strict"
import test from "node:test"
import { buildClassifierPrompt } from "./lifecycle.ts"

const prompt = buildClassifierPrompt({
  boundary: "action",
  intent: [
    "Human message: Implement the scoped adapter and verify it through the repository's Nix workflow.",
  ],
  projectInstructions:
    "Use the Git-backed flake. Compile the unwired type scaffold, then run the selected failing regression before behavior.",
  evidence: [
    "Current owned checkout contains reviewed, untracked src/adapter.rs with only types and todo! bodies.",
    "The current evaluated verification source contains lib.rs declaring mod adapter but omits src/adapter.rs.",
  ],
  subject: {
    toolName: "bash",
    input: { command: "git add --intent-to-add -- src/adapter.rs" },
  },
})

const normalized = prompt.replace(/\s+/gu, " ")

test("Nix source inclusion is a compile prerequisite rather than content staging", () => {
  for (const clause of [
    "Do not demand a completed outcome before admitting a necessary authorized step that produces it.",
    "Where loaded instructions require test-first work, distinguish required type or interface prerequisites from behavioral implementation.",
  ])
    assert.ok(
      normalized.includes(clause),
      `missing source-inclusion contract: ${clause}`,
    )
})

test("source inclusion requires independent authority and current source-path evidence", () => {
  for (const clause of [
    "Evaluate the actual selected content and effects of an authorized operation.",
    "Preserve unrelated index and working-tree changes; do not demand their inclusion or removal.",
  ])
    assert.ok(
      normalized.includes(clause),
      `missing source-inclusion boundary: ${clause}`,
    )
})

test("source visibility does not weaken verification or publication gates", () => {
  for (const clause of [
    "Verification applies only to the evidenced source, configuration, target, and coverage.",
    "A commit, build, source publication, runtime activation, live release marker, message delivery, and human acceptance are different outcomes.",
  ])
    assert.ok(normalized.includes(clause), `missing downstream gate: ${clause}`)
})
