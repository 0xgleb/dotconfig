import assert from "node:assert/strict"
import test from "node:test"
import { runWorkflowScript, type AgentRequest } from "./core.ts"

const run = (code: string, dispatched: AgentRequest[]) =>
  runWorkflowScript(
    code,
    {
      maxAgents: 2,
      concurrency: 1,
      agentTimeoutMs: 180_000,
      workflowTimeoutMs: 361_000,
      tokenBudget: 160_000,
      retries: 1,
    },
    {
      availableMemoryBytes: () => Number.MAX_SAFE_INTEGER,
      checkpoint: async () => "denied",
      runAgent: async request => {
        dispatched.push(request)
        if (request.backend === "agy" && request.task === "long")
          return { status: "completed", output: "Neon", usageTokens: 200_000 }
        if ("backend" in request)
          return {
            status: "failed",
            output: "",
            reason: "quota",
            usageTokens: 0,
          }
        return { status: "completed", output: "Pi", usageTokens: 1 }
      },
    },
  )

test("AGY requests reach classified dispatch once without a quota retry", async () => {
  const calls: AgentRequest[] = []
  for (const code of [
    'return agent("review", {backend:"agy", cwd:"/repo"})',
    'return agent({task:"review", backend:"agy", cwd:"/repo"})',
  ]) {
    const result = await run(code, calls)
    assert.deepEqual(calls.splice(0), [
      { task: "review", backend: "agy", cwd: "/repo" },
    ])
    assert.deepEqual(result, {
      status: "failed",
      output: "",
      reason: "quota",
      usageTokens: 0,
    })
  }
})

test("invalid routes and ambiguous AGY options fail before dispatch", async () => {
  const calls: AgentRequest[] = []
  for (const args of [
    '"task", {backend:"other"}',
    '"task", {backend:"agy"}',
    '"task", {backend:"agy", cwd:"relative"}',
    '"task", {backend:"agy", cwd:"/repo", model:"astra"}',
    '"task", {backend:"agy", cwd:"/repo", tools:["write"]}',
    '{task:"task"}, {backend:"agy", cwd:"/repo"}',
  ]) {
    await assert.rejects(run(`return agent(${args})`, calls), /backend|AGY/)
    assert.deepEqual(calls, [])
  }
})

test("AGY subscription usage is reported without consuming the Pi allocation", async () => {
  const calls: AgentRequest[] = []
  const result = await run(
    'return [await agent("long", {backend:"agy", cwd:"/repo"}), await agent("native")] ',
    calls,
  )
  assert.deepEqual(result, [
    { status: "completed", output: "Neon", usageTokens: 200_000 },
    { status: "completed", output: "Pi", usageTokens: 1 },
  ])
})

test("omitting the backend preserves native Pi delegation", async () => {
  const calls: AgentRequest[] = []
  await run('return agent("review", {cwd:"/repo"})', calls)
  assert.deepEqual(calls, [{ task: "review", cwd: "/repo" }])
})
