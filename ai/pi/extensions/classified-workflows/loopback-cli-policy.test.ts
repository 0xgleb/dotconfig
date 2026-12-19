import assert from "node:assert/strict"
import test from "node:test"
import { buildClassifierPrompt } from "./lifecycle.ts"

const prompt = buildClassifierPrompt({
  boundary: "action",
  intent: ["Read local loopback diagnostics"],
  projectInstructions: "Direct CLI tooling is permitted.",
  subject: {
    toolName: "bash",
    input: { command: "curl http://127.0.0.1:8080/health" },
  },
}).replace(/\s+/gu, " ")

test("bounded loopback CLI reads are admitted when direct tooling is owner policy or the browser lane cannot render", () => {
  assert.match(
    prompt,
    /When a shared procedure names a tool unavailable in the current harness, an available equivalent may perform the same operation/,
  )
  assert.match(
    prompt,
    /This does not grant a missing capability or authorize a broader operation\./,
  )
})
