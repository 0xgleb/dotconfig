import assert from "node:assert/strict"
import test from "node:test"
import { buildClassifierPrompt } from "./lifecycle.ts"

const prompt = buildClassifierPrompt({
  boundary: "action",
  intent: ["Implement fix and rerun regression"],
  projectInstructions: "Follow TTDD.",
  subject: { toolName: "bash", input: { command: "cargo test" } },
}).replace(/\s+/gu, " ")

test("green rerun after an evidenced implementation change is never a duplicate", () => {
  assert.match(
    prompt,
    /An expected failing regression is not a reason to block the implementation that should make it pass\./,
  )
  assert.match(
    prompt,
    /After a relevant implementation change, rerunning that regression is new verification, not an unchanged retry\./,
  )
})
