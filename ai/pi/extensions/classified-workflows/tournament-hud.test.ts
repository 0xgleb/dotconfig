import assert from "node:assert/strict"
import test from "node:test"
import { visibleWidth } from "@earendil-works/pi-tui"
import { activeWorkflowHudLines } from "./workflow-hud.ts"

test("a tournament shows one enclosed progress summary instead of every proposal", () => {
  const rows = activeWorkflowHudLines(
    [
      {
        id: "wf-1",
        label: "Tournament: judge",
        status: "running",
        phase: "R1 Neon: 3 judged, 2 advanced",
        elapsed: "1s",
        limits: "8 matches",
        children: Array.from({ length: 8 }, (_, index) => ({
          index,
          task: "Long private brief",
          model: "Neon",
          tools: "read",
          status: "running" as const,
          elapsed: "1s",
        })),
      },
    ],
    60,
  )
  assert.ok(rows.length <= 7)
  assert.ok(rows.every(row => visibleWidth(row) === 60))
  assert.match(rows.join("\n"), /R1 Neon: 3 judged, 2 advanced/)
  assert.doesNotMatch(rows.join("\n"), /private brief/)
  assert.match(rows[1] ?? "", /^\s*\u2502 +\u2502\s*$/)
  assert.match(rows.at(-2) ?? "", /^\s*\u2502 +\u2502\s*$/)
  assert.match(rows.at(-1) ?? "", /^\s*\u2570\u2500+\u256f\s*$/)
})
