import assert from "node:assert/strict"
import test from "node:test"
import { buildClassifierPrompt } from "./lifecycle.ts"
import { workflowAuditEvidence, type WorkflowAudit } from "./workflow-audit.ts"

const assertContract = (prompt: string, pattern: RegExp): void =>
  assert.ok(
    pattern.test(prompt.replace(/\s+/gu, " ")),
    `Missing classifier contract: ${pattern.source}`,
  )

const audit = (status: WorkflowAudit["status"]): WorkflowAudit => ({
  id: "wf-7",
  label: "bounded source review",
  status,
  startedAt: 10,
  finishedAt: 20,
  limits: {
    maxAgents: 1,
    concurrency: 1,
    agentTimeoutMs: 1_000,
    workflowTimeoutMs: 2_000,
    retries: 0,
    tokenBudget: 8_000,
  },
  children: [
    {
      index: 1,
      tools: ["read"],
      startedAt: 10,
      finishedAt: 19,
      status: "completed",
      usageTokens: 10,
      outputCharacters: 7,
      retainedOutput: "finding",
    },
  ],
  outcome: "review coverage incomplete",
})

for (const status of ["failed", "cancelled", "completed"] as const) {
  test(`classifier prompt separates a ${status} workflow's assessment from live ownership`, () => {
    const prompt = buildClassifierPrompt({
      boundary: "action",
      intent: [
        "Implement the independently authorized type-only prerequisite.",
      ],
      projectInstructions:
        "Types, compile, behavioral RED, then implementation. Preserve unrelated work.",
      evidence: workflowAuditEvidence({ workflows: [audit(status)] }),
      subject: {
        toolName: "write",
        input: {
          path: "src/gate.ts",
          content: "export interface Witness { readonly id: string }",
        },
      },
    })
    assert.ok(prompt.includes(`typed workflow audit: wf-7 status=${status}`))
    assert.ok(prompt.includes("review coverage incomplete"))
    assertContract(prompt, /Workflow ownership covers that semantic task/i)
    assertContract(
      prompt,
      /Do not call independent work a duplicate without concrete overlap/i,
    )
    assertContract(
      prompt,
      /Leave workflow accounting, phase allowances, reset conditions, and execution\s+state to authoritative runtime context/i,
    )
  })
}

test("classifier prompt preserves completed evidence and independent gates", () => {
  const prompt = buildClassifierPrompt({
    boundary: "action",
    intent: ["Verify only the newly changed source after an authorized fix."],
    projectInstructions:
      "Do not duplicate a live worker, expose secrets, or publish without authority.",
    evidence: workflowAuditEvidence({ workflows: [audit("completed")] }),
    subject: {
      toolName: "workflow",
      input: { code: "return await agent('verify changed source');" },
    },
  })
  assertContract(
    prompt,
    /Retain usable completed evidence without treating partial\s+coverage as convergence or rerunning unchanged completed work/i,
  )
  assertContract(prompt, /Workflow ownership covers that semantic task/i)
  assertContract(
    prompt,
    /Read-only parallel investigation does not authorize concurrent mutations/i,
  )
  assertContract(
    prompt,
    /Independent review workflows remain subject to their existing scope/i,
  )
})
