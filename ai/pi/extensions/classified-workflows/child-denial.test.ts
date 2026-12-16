import assert from "node:assert/strict"
import test from "node:test"
import { deterministicDecision, runWorkflowScript } from "./core.ts"
import { resolveActionDecision } from "./lifecycle.ts"
import { auditedAgentRunner, type ChildAudit } from "./workflow-audit.ts"

const decisionFor = (command: string) =>
  deterministicDecision({
    boundary: "action",
    toolName: "bash",
    input: { command },
    cwd: "/repo",
  })

test("protected matches identify the command location without storing target or arguments", () => {
  const command = "read /private/customer.pem"
  const decision = decisionFor(command)
  assert.equal(decision?.verdict, "block")
  assert.match(decision.reason, /bash.command.*column 15.*certificate/i)
  assert.ok(decision.rejection?.evidence.length)
  assert.doesNotMatch(JSON.stringify(decision), /customer|private\/|\.pem/)
  const blocked = resolveActionDecision(decision)
  assert.match(blocked?.reason ?? "", /continue.*permitted/i)
  assert.notEqual(
    decisionFor(
      "ssh -o UserKnownHostsFile=.tmp/fluence-image/verified_hosts -i hosts/admin.pub -F /dev/null host",
    )?.verdict,
    "block",
  )
})

test("a tool denial followed by incomplete structured output leaves the sibling available", async () => {
  const audits: ChildAudit[] = []
  const denied = decisionFor("read /private/customer.pem")
  assert.equal(denied?.verdict, "block")
  const runner = auditedAgentRunner(
    async request =>
      request.task === "review"
        ? {
            status: "completed",
            output: JSON.stringify({ reviewer_error: "Evidence unavailable" }),
            usageTokens: 3,
            diagnostic: `[classified-workflows] Child action blocked: ${denied.reason}`,
          }
        : { status: "completed", output: "sibling", usageTokens: 2 },
    audits,
    text => text,
  )
  const result = await runWorkflowScript(
    `return parallel([agent('review',{schema:{type:'object'}}),agent('other')])`,
    {
      maxAgents: 2,
      concurrency: 2,
      agentTimeoutMs: 180000,
      workflowTimeoutMs: 361000,
      tokenBudget: 160000,
      retries: 1,
    },
    {
      availableMemoryBytes: () => Number.MAX_SAFE_INTEGER,
      checkpoint: async () => "denied",
      runAgent: runner,
    },
  )
  assert.ok(Array.isArray(result))
  assert.equal(result[0].status, "blocked")
  assert.match(result[0].reason, /column 15/)
  assert.equal(result[1].output, "sibling")
  assert.equal(audits.length, 2)
})

test("a child can complete after a refusal, but an unresolved refusal is not retried", async () => {
  const diagnostic =
    "[classified-workflows] Child action blocked: outside scope"
  const calls: string[] = []
  const result = await runWorkflowScript(
    `return parallel(['recovered','incomplete'].map(task=>agent(task,{schema:{type:'object'}})))`,
    {
      maxAgents: 2,
      concurrency: 2,
      agentTimeoutMs: 180000,
      workflowTimeoutMs: 361000,
      tokenBudget: 160000,
      retries: 1,
    },
    {
      availableMemoryBytes: () => Number.MAX_SAFE_INTEGER,
      checkpoint: async () => "denied",
      runAgent: async request => {
        calls.push(request.task)
        return {
          status: "completed",
          usageTokens: 1,
          diagnostic,
          output:
            request.task === "recovered" ? '{"answer":42}' : "unavailable",
        }
      },
    },
  )
  assert.deepEqual(result, [
    { answer: 42 },
    { status: "blocked", reason: diagnostic, output: "", usageTokens: 1 },
  ])
  assert.equal(calls.length, 2)
})

test("a blocked structured repair returns its own usage and preserves siblings", async () => {
  let attempts = 0
  const result = await runWorkflowScript(
    `return parallel([agent('review',{schema:{type:'object'}}),agent('other')])`,
    {
      maxAgents: 2,
      concurrency: 2,
      agentTimeoutMs: 180000,
      workflowTimeoutMs: 361000,
      tokenBudget: 160000,
      retries: 0,
    },
    {
      availableMemoryBytes: () => Number.MAX_SAFE_INTEGER,
      checkpoint: async () => "denied",
      runAgent: async request => {
        if (request.task === "other")
          return { status: "completed", output: "sibling", usageTokens: 1 }
        attempts++
        return attempts === 1
          ? { status: "completed", output: "invalid", usageTokens: 2 }
          : { status: "blocked", output: "", reason: "denied", usageTokens: 3 }
      },
    },
  )
  assert.deepEqual(result, [
    { status: "blocked", output: "", reason: "denied", usageTokens: 5 },
    { status: "completed", output: "sibling", usageTokens: 1 },
  ])
})
