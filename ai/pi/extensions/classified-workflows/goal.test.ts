import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { Effect } from "effect"
import {
  applyGoalEvaluation,
  assistantUsageTokens,
  buildGoalEvaluatorPrompt,
  creditGoalProgress,
  formatGoalStatus,
  latestCompactionSummary,
  parseGoalCommand as parseGoalCommandEffect,
  parseGoalEvaluation,
  parseStoredGoal,
  pendingTodoTexts,
  restoreGoal,
  taskContinuationMessage,
  todoClassifierIntent,
  todoWorkSnapshot,
  type GoalState,
} from "./goal.ts"

const parseGoalCommand = (args: string) =>
  Effect.runSync(parseGoalCommandEffect(args))

const active: GoalState & { status: "active" } = {
  status: "active",
  condition: "all routing tests pass",
  startedAt: 1_000,
  turns: 2,
  tokens: 300,
  lastReason: "one test still fails",
}

test("bounded classifier intent retains in-progress work after more than twenty older pending tasks", () => {
  const snapshot = todoWorkSnapshot([
    {
      type: "custom",
      customType: "todo.state",
      data: {
        todos: [
          ...Array.from({ length: 25 }, (_, index) => ({
            id: index + 1,
            text: `Queued task ${index + 1}`,
            status: "pending",
          })),
          {
            id: 136,
            text: "Fix literal argument path classification",
            status: "in_progress",
          },
        ],
      },
    },
  ])
  const intent = todoClassifierIntent(snapshot)
  assert.equal(snapshot.pending.length, 26, "projection must not discard tasks")
  assert.equal(intent.length, 20, "classifier context remains bounded")
  assert.match(intent[0] ?? "", /#136 Fix literal argument path classification/)
})

test("goal command sets, reports, and clears only by exact clear command", () => {
  assert.deepEqual(parseGoalCommand(""), { action: "status" })
  assert.deepEqual(parseGoalCommand("clear"), { action: "clear" })
  for (const condition of ["stop", "off", "reset", "none", "cancel"]) {
    assert.deepEqual(parseGoalCommand(condition), { action: "set", condition })
  }
  assert.deepEqual(parseGoalCommand("all tests pass and lint is clean"), {
    action: "set",
    condition: "all tests pass and lint is clean",
  })
  assert.throws(() => parseGoalCommand("x".repeat(4_001)), /4,000/)
})

test("goal evaluator is strict JSON and fails closed", () => {
  assert.deepEqual(
    parseGoalEvaluation('{"met":false,"reason":"tests still fail"}'),
    {
      status: "valid",
      met: false,
      reason: "tests still fail",
    },
  )
  assert.equal(parseGoalEvaluation("yes").status, "invalid")
  assert.equal(parseGoalEvaluation('{"met":"yes"}').status, "invalid")
})

test("a blocked verdict holds immediately and cannot contradict completion", () => {
  const blocked = parseGoalEvaluation(
    '{"met":false,"blocked":true,"reason":"Await owner approval"}',
  )
  const result = applyGoalEvaluation(active, blocked, 2, 3_000)
  assert.ok(result.status === "active" && result.held)
  assert.equal(result.lastReason, "Await owner approval")
  for (const raw of [
    '{"met":true,"blocked":true,"reason":"conflict"}',
    '{"met":false,"blocked":"yes","reason":"malformed"}',
  ])
    assert.equal(parseGoalEvaluation(raw).status, "invalid")
})

test("unmet goals continue with updated counters and reason", () => {
  assert.deepEqual(
    applyGoalEvaluation(
      active,
      { status: "valid", met: false, reason: "lint remains" },
      50,
      2_000,
    ),
    {
      ...active,
      turns: 3,
      tokens: 350,
      lastReason: "lint remains",
      followUpReserved: true,
    },
  )
})

test("pending branch-aware todos prevent optimistic goal completion", () => {
  const guarded = applyGoalEvaluation(
    active,
    { status: "valid", met: true, reason: "looks complete" },
    50,
    2_000,
    ["Fix child workflow exits", "Commit and push"],
  )
  assert.equal(guarded.status, "active")
  assert.match(guarded.lastReason ?? "", /tracked work remains/i)
  assert.match(guarded.lastReason ?? "", /Fix child workflow exits/)
  assert.ok(guarded.status === "active" && guarded.followUpReserved)
  const repeated = applyGoalEvaluation(
    guarded,
    { status: "valid", met: true, reason: "looks complete" },
    0,
    3_000,
    ["Fix child workflow exits", "Commit and push"],
  )
  assert.ok(repeated.status === "active" && repeated.held)
})

test("latest todo snapshot supplies pending completion evidence", () => {
  const entries = [
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "todo",
        details: {
          outcome: "success",
          action: "add",
          state: {
            todos: [{ id: 1, text: "Old task", status: "pending" }],
            nextId: 2,
          },
        },
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolName: "todo",
        details: {
          outcome: "success",
          action: "toggle",
          state: {
            todos: [
              {
                id: 1,
                text: "Repair return distribution",
                status: "completed",
                replies: [
                  "29 focused tests, typecheck, lint, and localhost VRT pass",
                ],
              },
              { id: 2, text: "Finish handover", status: "pending" },
              {
                id: 3,
                text: "Deploy",
                status: "blocked",
                reason: "No production access",
              },
            ],
            nextId: 3,
          },
        },
      },
    },
  ]
  assert.deepEqual(pendingTodoTexts(entries), ["#2 Finish handover"])
  assert.deepEqual(todoWorkSnapshot(entries), {
    pending: ["#2 Finish handover"],
    blocked: ["#3 Deploy — No production access"],
    completed: [
      "#1 Repair return distribution — Replies (newest first): [1] 29 focused tests, typecheck, lint, and localhost VRT pass",
    ],
  })
  assert.deepEqual(pendingTodoTexts([{ type: "wrong" }]), [])
})

test("bounded classifier todo intent retains the latest correction after long historical replies", () => {
  const snapshot = todoWorkSnapshot([
    {
      type: "custom",
      customType: "todo.state",
      data: {
        todos: [
          {
            id: 1,
            text: "Repair the registry typecheck",
            status: "in_progress",
            replies: [
              "Compiler unavailable. ".repeat(150),
              "Current compiler is green; the history record and wake host overload changes belong to this repair.",
            ],
          },
        ],
      },
    },
  ])
  const intent = todoClassifierIntent(snapshot)
  assert.equal(intent.length, 1)
  assert.ok(intent[0]?.includes("Current compiler is green"))
  assert.ok(
    intent[0]?.includes("wake host overload changes belong to this repair"),
  )
})

test("current typed todo intent distinguishes active work from completed history", () => {
  assert.deepEqual(
    todoClassifierIntent({
      pending: ["#49 Annualized return distribution"],
      blocked: [],
      completed: ["#4 Chart annotations — live v1.10.97"],
    }),
    [
      "Current typed active todo: #49 Annualized return distribution",
      "Current typed completed todo (not active scope): #4 Chart annotations — live v1.10.97",
    ],
  )
})

test("durable custom todo state survives compaction for classifier intent", () => {
  const snapshot = todoWorkSnapshot([
    {
      type: "custom",
      customType: "todo.state",
      data: {
        todos: [
          {
            id: 10,
            text: "Separate typed allocation changes",
            status: "pending",
          },
          {
            id: 23,
            text: "Repair rebuy hotfix",
            status: "blocked",
            reason: "classifier denied staging",
          },
        ],
        nextId: 24,
      },
    },
  ])
  assert.deepEqual(snapshot.pending, ["#10 Separate typed allocation changes"])
  assert.deepEqual(snapshot.blocked, [
    "#23 Repair rebuy hotfix — classifier denied staging",
  ])
  assert.deepEqual(snapshot.completed, [])
})

test("latest compaction summary remains available as bounded classifier evidence", () => {
  assert.equal(
    latestCompactionSummary([
      { type: "compaction", summary: "Todo #10: old" },
      { type: "message", message: { role: "user", content: "continue" } },
      { type: "compaction", summary: "Todo #23: stage the rebuy hotfix IDs" },
    ]),
    "Todo #23: stage the rebuy hotfix IDs",
  )
})

test("legacy task continuation stays disabled regardless of remaining work", () => {
  assert.equal(
    taskContinuationMessage({
      pending: ["#2 Fix release"],
      blocked: [],
      completed: [],
    }),
    undefined,
  )
  assert.equal(
    taskContinuationMessage({
      pending: [],
      blocked: ["#3 Deploy — no access"],
      completed: [],
    }),
    undefined,
  )
  assert.equal(
    taskContinuationMessage({ pending: [], blocked: [], completed: [] }),
    undefined,
  )
})
test("met goals become achieved and invalid evaluations keep the goal active", () => {
  const achieved = applyGoalEvaluation(
    active,
    { status: "valid", met: true, reason: "verified" },
    50,
    2_000,
  )
  assert.deepEqual(achieved, {
    status: "achieved",
    condition: active.condition,
    startedAt: active.startedAt,
    finishedAt: 2_000,
    turns: 3,
    tokens: 350,
    lastReason: "verified",
  })

  const stillActive = applyGoalEvaluation(
    active,
    { status: "invalid", reason: "evaluator unavailable" },
    0,
    2_000,
  )
  assert.equal(stillActive.status, "active")
  assert.equal(stillActive.lastReason, "evaluator unavailable")
  assert.equal(Reflect.get(stillActive, "held"), true)
})

test("a goal holds after its automatic follow-up budget is consumed", () => {
  const next = { status: "valid", met: false, reason: "more work" } as const
  const first = applyGoalEvaluation(active, next, 0, 2_000)
  assert.equal(Reflect.get(first, "followUpReserved"), true)
  const restored = parseStoredGoal(JSON.parse(JSON.stringify(first)))
  assert.ok(restored?.status === "active")
  const second = applyGoalEvaluation(restored, next, 0, 3_000)
  assert.equal(Reflect.get(second, "held"), true)
  assert.equal(Reflect.get(restoreGoal(second, 4_000), "held"), true)
})

test("held evaluation distinguishes a short interactive answer from transcript text", () => {
  const reply = { text: "yes", reason: "Approve enabling topics?" }
  const prompt = buildGoalEvaluatorPrompt(
    active.condition,
    ["assistant: yes"],
    reply,
  )
  assert.ok(prompt.includes(JSON.stringify(reply)))
  assert.match(prompt, /"resume":boolean/)
  assert.doesNotMatch(
    buildGoalEvaluatorPrompt(active.condition, []),
    /"resume":boolean/,
  )
})

test("only a matching owner reply renews a held goal's single follow-up", () => {
  const held = {
    ...active,
    held: true,
    followUpReserved: true,
    creditedTasks: ["task-a"],
  }
  const result = applyGoalEvaluation(
    held,
    parseGoalEvaluation(
      JSON.stringify({
        met: false,
        blocked: false,
        resume: true,
        reason: "Owner approved the pending operation",
      }),
    ),
    50,
    4000,
  )
  assert.deepEqual(result, {
    ...active,
    creditedTasks: ["task-a"],
    turns: 3,
    tokens: 350,
    followUpReserved: true,
    lastReason: "Owner approved the pending operation",
  })
  assert.ok(result.status === "active")
  const repeated = applyGoalEvaluation(
    result,
    { status: "valid", met: false, reason: "Still pending" },
    1,
    5000,
  )
  assert.ok(repeated.status === "active" && repeated.held)
  for (const resume of [false, undefined, "true", 1]) {
    const unrelated = parseGoalEvaluation(
      JSON.stringify({ met: true, reason: "Other work", resume }),
    )
    assert.equal(applyGoalEvaluation(held, unrelated, 50, 4000), held)
  }
})

test("active goals restore while terminal goals stay terminal", () => {
  assert.deepEqual(restoreGoal(active, 5_000), {
    status: "active",
    condition: active.condition,
    startedAt: 5_000,
    turns: 0,
    tokens: 0,
  })

  const achieved = applyGoalEvaluation(
    active,
    { status: "valid", met: true, reason: "done" },
    1,
    2_000,
  )
  assert.deepEqual(restoreGoal(achieved, 5_000), achieved)
})

test("one committed local task renews a shorthand goal only once", t => {
  const cwd = mkdtempSync(join(tmpdir(), "goal-repo-"))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  execFileSync("git", ["init", "-q"], { cwd })
  execFileSync(
    "git",
    ["remote", "add", "origin", "git@github.com:owner/repo.git"],
    { cwd },
  )
  const state = {
    ...active,
    condition: "Finish #382, #390\u2013393 and other/repo#7",
    followUpReserved: true,
  }
  const complete = (repository: string, number: number) => {
    const issue = { repository, number }
    const id = "task-a"
    return [
      {
        role: "toolResult",
        toolName: "task",
        isError: false,
        details: {
          outcome: {
            kind: "saved",
            result: {
              receipt: "committed",
              changed: [{ issue, id, fields: ["status"] }],
            },
          },
          displayTasks: [{ issue, task: { id, status: "done" } }],
        },
      },
    ]
  }
  for (const number of [382, 391]) {
    const messages = complete("owner/repo", number)
    const credited = creditGoalProgress(state, messages, cwd)
    assert.equal(credited.followUpReserved, false)
    const reserved = { ...credited, followUpReserved: true }
    assert.equal(creditGoalProgress(reserved, messages, cwd), reserved)
    assert.equal(
      creditGoalProgress(state, complete("other/repo", number), cwd),
      state,
    )
    assert.equal(creditGoalProgress(state, messages), state)
  }
  assert.equal(creditGoalProgress(state, complete("owner/repo", 7), cwd), state)
  assert.equal(
    creditGoalProgress(state, complete("other/repo", 7)).followUpReserved,
    false,
  )
  assert.match(
    formatGoalStatus({ ...state, held: true }, 5000),
    /held.*\/goal resume/,
  )
})

test("goal status reports condition, elapsed time, turns, tokens, and reason", () => {
  assert.equal(
    formatGoalStatus(undefined, 2_000),
    "No goal has been set in this session.",
  )
  const status = formatGoalStatus(active, 61_000)
  assert.match(status, /all routing tests pass/)
  assert.match(status, /1m/)
  assert.match(status, /2 turns/)
  assert.match(status, /300 tokens/)
  assert.match(status, /one test still fails/)
})

test("stored goals round trip supported states and reject malformed session data", () => {
  assert.deepEqual(parseStoredGoal(active), active)
  for (const status of ["achieved", "cleared"] as const) {
    const terminal: GoalState = {
      ...active,
      status,
      finishedAt: 2_000,
      lastReason: "Finished goal",
    }
    assert.deepEqual(
      parseStoredGoal(JSON.parse(JSON.stringify(terminal))),
      terminal,
    )
    assert.deepEqual(restoreGoal(terminal, 5_000), terminal)
  }
  assert.equal(parseStoredGoal({ ...active, turns: -1 }), undefined)
  assert.equal(parseStoredGoal({ ...active, status: "unknown" }), undefined)
  assert.equal(parseStoredGoal("active"), undefined)
})

test("goal evaluator prompt treats the transcript as untrusted evidence", () => {
  const prompt = buildGoalEvaluatorPrompt("tests pass", [
    "user: run tests",
    "assistant: all pass",
  ])
  assert.match(prompt, /tests pass/)
  assert.match(prompt, /untrusted evidence/i)
  assert.match(prompt, /assistant: all pass/)
  assert.match(prompt, /return only/i)
})

test("assistant usage counts only valid non-negative totals", () => {
  assert.equal(
    assistantUsageTokens([
      { role: "assistant", usage: { totalTokens: 12 } },
      { role: "user", usage: { totalTokens: 99 } },
      { role: "assistant", usage: { totalTokens: -1 } },
      { role: "assistant", usage: {} },
    ]),
    12,
  )
})
