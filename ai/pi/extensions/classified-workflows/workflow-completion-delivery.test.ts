import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")

const completion = (start: string, end: string) => {
  const from = source.indexOf(start)
  const to = source.indexOf(end, from)
  assert.ok(from >= 0 && to > from)
  return source.slice(from, to)
}

const sender = completion(
  "  const showWorkflowMessage",
  "  const workflowOutput",
)
const background = completion(
  "        showWorkflowMessage(\n          `${summary}\\nResult:",
  "\n      })",
)
const detached = completion(
  "            showWorkflowMessage(\n              `${summary}\\n${message}",
  "\n            renderWorkflowPanel(ctx)",
)

for (const [name, code, status] of [
  ["background", background, "completed"],
  ["detached", detached, "completed"],
  ["detached", detached, "failed"],
  ["detached", detached, "cancelled"],
  [
    "notice",
    'showWorkflowMessage(summary, { status: "completed" })',
    "completed",
  ],
]) {
  test(`${name} ${status} only requests a follow-up when it can resume`, () => {
    for (const continuationPaused of [false, true]) {
      const deliveries: Array<{ message: unknown; options: unknown }> = []
      new Function(
        "pi",
        "continuationPaused",
        "status",
        stripTypeScriptTypes(`
          const workflowLifecycleActive = true
          const WORKFLOW_MESSAGE = "classified-workflows.background-message"
          const id = "wf-1", auditId = id, auditLabel = "review", summary = "done"
          const message = "review output", result = { verdict: "clean" }
          const workflow = { status: "completed", label: auditLabel, output: message }
          const detachedWorkflow = { status, result }
          const workflowStructuredResultValue = value => value
          ${sender}
          ${code}
        `),
      )(
        {
          sendMessage: (message: unknown, options: unknown) =>
            deliveries.push({ message, options }),
        },
        continuationPaused,
        status,
      )
      assert.deepEqual(deliveries, [
        {
          message: {
            customType: "classified-workflows.background-message",
            content:
              name === "notice"
                ? "done"
                : name === "background"
                  ? "done\nResult:\nreview output"
                  : "done\nreview output",
            display: true,
            details:
              name === "notice"
                ? { status: "completed" }
                : {
                    id: "wf-1",
                    ...(!continuationPaused && status === "completed"
                      ? { parentDelivery: "followUp" }
                      : {}),
                    status,
                    label: "review",
                    summary: "done",
                    structuredResult: { verdict: "clean" },
                  },
          },
          options:
            !continuationPaused && name !== "notice" && status === "completed"
              ? { triggerTurn: true, deliverAs: "followUp" }
              : { triggerTurn: false },
        },
      ])
    }
  })
}
