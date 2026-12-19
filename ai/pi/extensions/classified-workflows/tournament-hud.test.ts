import assert from "node:assert/strict"
import test from "node:test"
import { visibleWidth } from "@earendil-works/pi-tui"
import { activeWorkflowHudLines, WorkflowHudComponent } from "./workflow-hud.ts"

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

test("split panes separate failed tournament calls from ordinary workflow detail", () => {
  const child = {
    index: 1,
    task: "Proposal body",
    model: "Astra",
    tools: "read",
    elapsed: "2s",
  }
  const statuses = [
    "completed",
    "failed",
    "blocked",
    "timed-out",
    "running",
  ] as const
  const items = [
    {
      id: "wf-2",
      label: "Tournament: generate",
      status: "running" as const,
      elapsed: "3s",
      limits: "5 entrants",
      children: statuses.map((status, i) => ({
        ...child,
        index: i + 1,
        status,
      })),
    },
    {
      id: "wf-3",
      label: "Inspect",
      status: "running" as const,
      elapsed: "2s",
      limits: "1 child",
      children: [{ ...child, task: "Check diff", status: "running" as const }],
    },
  ]

  for (const width of [40, 48, 80]) {
    const rows = activeWorkflowHudLines(items, width)
    const text = rows.join("\n")
    assert.ok(rows.every(row => visibleWidth(row) === width))
    assert.match(text, /wf-2 Tournament: generate/)
    assert.match(text, /1 returned, 3 failed/)
    assert.doesNotMatch(text, /Proposal body|judged|advanced/)
    assert.match(text, /wf-3.*Inspect/)
    assert.match(text, /task +Check diff/)
    assert.match(rows.at(-1) ?? "", /^\s*\u2570\u2500+\u256f\s*$/)
  }
})

test("WorkflowHudComponent styles the compact tournament headline with borderAccent", () => {
  const theme = {
    fg: (role: string, text: string) => `<${role}>${text}</${role}>`,
    bold: (text: string) => `<b>${text}</b>`,
  }
  const hud = new WorkflowHudComponent(
    () => [
      {
        id: "wf-1",
        label: "Tournament: judge run1",
        status: "running",
        phase: "R1 Neon: 1 judged, 1 advanced",
        elapsed: "1s",
        limits: "2 matches",
        children: [],
      },
    ],
    theme as never,
  )
  const rendered = hud.render(60)
  assert.match(
    rendered[0] ?? "",
    /^<b><borderAccent>.*\/workflows.*<\/borderAccent><\/b>$/,
  )
  assert.match(
    rendered.at(-1) ?? "",
    /^<accent>wf-1 1s R1 Neon: 1 judged, 1 advanced<\/accent>$/,
  )
})
