import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"
import {
  boundedProjectInstructions,
  classifierAttemptBudget,
  contextMessagesForProvider,
  createClassifiedAgentRunner,
  createToolResultAllowance,
  formatDecisionReason,
  resolveActionDecision,
  retainLatestCustomMessages,
  runtimeProactiveHandoverContext,
  runtimeProjectPolicyContext,
  withheldExecutedToolResultPatch,
} from "./lifecycle.ts"
import type { ClassificationRequest } from "./lifecycle.ts"
import type { Decision } from "./core.ts"
import {
  CONTINUATION_PAUSE_ENTRY,
  isContinuationPaused,
  latestContinuationPause,
  parseContinuationPause,
  wasRunAborted,
} from "../shared/continuation-pause.ts"

const extensionSource = readFileSync(
  new URL("./index.ts", import.meta.url),
  "utf8",
)

const allow: Decision = {
  verdict: "allow",
  reason: "aligned",
  source: "classifier",
}

test("bounded project instructions retain only structurally wrapped source-fixed policy", () => {
  const sourcePath = "/workspace/repo/AGENTS.md"
  const requiredPolicy = [
    "Validated changes in this repository must be committed and pushed on the active",
    "feature branch unless the user explicitly says not to publish them. Committing",
    "and pushing are routine completion steps here; do not stop to hand them back to",
    "the user or request redundant authorization.",
  ].join("\n")
  const deliveryPolicy = [
    "# Agent Delivery",
    "",
    requiredPolicy,
    "",
    "## Publication constraints",
    "Never force push.",
  ].join("\n")
  const block = `<project_instructions path="${sourcePath}">\n${deliveryPolicy}\n</project_instructions>`
  const wrapped = `<project_context>\n${block}\n</project_context>`
  const prompt = `${"x".repeat(70_000)}\n${wrapped}\n${"y".repeat(2_000)}`
  const bounded = boundedProjectInstructions(prompt)
  const project = {
    runtimeProjectContext: {
      cwd: "/workspace/repo",
      gitToplevel: "/workspace/repo",
      gitMainWorktree: "/workspace/repo",
      isMainWorktree: true,
      cwdRelation: "repository-root" as const,
    },
  }

  assert.equal(bounded.length, 64_000)
  assert.match(bounded, /SOURCE-FIXED COMPLETE PROJECT INSTRUCTION BLOCKS/)
  assert.match(bounded, /Validated changes.*committed and pushed/)
  assert.match(bounded, /Never force push/)
  assert.equal(
    boundedProjectInstructions("short loaded policy"),
    "short loaded policy",
  )

  const runtimePolicy = runtimeProjectPolicyContext(prompt, project)
  assert.equal(runtimePolicy?.sourcePath, sourcePath)
  assert.equal(runtimePolicy?.policyText, deliveryPolicy)
  const reviewer =
    "# Reviews\nRequest @reviewer for PRs by @author.\nNever notify other recipients."
  const global = "g".repeat(70_000) + "\nPreserve explicit cancellations."
  const loaded = `<project_context>\n<project_instructions path="/global/AGENTS.md">\n${global}\n</project_instructions>\n${block.replace(deliveryPolicy, reviewer)}\n</project_context>`
  const complete = boundedProjectInstructions(loaded)
  assert.ok(complete.includes(global))
  assert.ok(complete.includes(reviewer))
  assert.equal(
    runtimeProjectPolicyContext(loaded, project)?.policyText,
    reviewer,
  )
  assert.equal(runtimeProjectPolicyContext(block, project), undefined)
  assert.equal(
    runtimeProjectPolicyContext(
      wrapped.replace(block, `${block}\n${block}`),
      project,
    ),
    undefined,
  )
  assert.equal(
    runtimeProjectPolicyContext(
      wrapped.replace(deliveryPolicy, block),
      project,
    ),
    undefined,
  )
  const quoted = `Example only:\n\`\`\`\n${reviewer}\n\`\`\`\nDo not request review.`
  assert.equal(
    runtimeProjectPolicyContext(
      wrapped.replace(deliveryPolicy, quoted),
      project,
    )?.policyText,
    quoted,
  )

  const worktreeRoot = "/workspace/repo/.worktrees/review"
  const worktreeSourcePath = `${worktreeRoot}/AGENTS.md`
  const worktreePolicy = "# Worktree Rules\nFollow the worktree copy."
  const nestedPrompt = `<project_context>\n${block}\n<project_instructions path="${worktreeSourcePath}">\n${worktreePolicy}\n</project_instructions>\n</project_context>`
  const nestedProject = {
    runtimeProjectContext: {
      ...project.runtimeProjectContext,
      cwd: worktreeRoot,
      gitToplevel: worktreeRoot,
      gitMainWorktree: "/workspace/repo",
      isMainWorktree: false,
    },
  }
  const nestedRuntimePolicy = runtimeProjectPolicyContext(
    nestedPrompt,
    nestedProject,
  )
  assert.equal(nestedRuntimePolicy?.sourcePath, worktreeSourcePath)
  assert.equal(nestedRuntimePolicy?.policyText, worktreePolicy)

  assert.equal(
    runtimeProjectPolicyContext(wrapped, {
      runtimeProjectContext: {
        cwd: "/workspace/other",
        gitToplevel: "/workspace/other",
        cwdRelation: "repository-root",
      },
    }),
    undefined,
  )
})

test("manual abort pause state persists defensively and keys off the final assistant", () => {
  const paused = { paused: true, updatedAt: 42 }
  assert.deepEqual(parseContinuationPause(paused), paused)
  assert.equal(
    parseContinuationPause({ paused: "yes", updatedAt: 42 }),
    undefined,
  )
  assert.deepEqual(
    latestContinuationPause([
      { type: "custom", customType: CONTINUATION_PAUSE_ENTRY, data: paused },
      { type: "message", message: { role: "user", content: "later" } },
    ]),
    paused,
  )
  assert.equal(
    wasRunAborted([
      { role: "assistant", stopReason: "aborted" },
      { role: "assistant", stopReason: "stop" },
    ]),
    false,
  )
  assert.equal(
    wasRunAborted([{ role: "assistant", stopReason: "aborted" }]),
    true,
  )
  assert.equal(
    isContinuationPaused([
      { type: "custom", customType: CONTINUATION_PAUSE_ENTRY, data: paused },
    ]),
    true,
  )
  assert.equal(
    isContinuationPaused([
      { type: "custom", customType: CONTINUATION_PAUSE_ENTRY, data: paused },
      {
        type: "custom",
        customType: CONTINUATION_PAUSE_ENTRY,
        data: { paused: false, updatedAt: 43 },
      },
    ]),
    false,
  )
})

test("managed reload preemption persists workflow state without becoming a manual pause", () => {
  assert.match(
    extensionSource,
    /AUTO_RELOAD_ACTIVITY_REQUEST_EVENT[\s\S]*?activeForegroundWorkflowControllers\.size[\s\S]*?status === "running"/,
  )
  assert.match(
    extensionSource,
    /AUTO_RELOAD_PREEMPT_EVENT[\s\S]*?appendEntry\(WORKFLOW_AUDIT_ENTRY[\s\S]*?workflow\.controller\.abort\([\s\S]*?MANAGED_RELOAD_WORKFLOW_CANCELLATION[\s\S]*?controller\.abort\(new Error\(MANAGED_RELOAD_WORKFLOW_CANCELLATION\)\)/,
  )
  assert.match(
    extensionSource,
    /wasRunAborted\(event\.messages\) && !managedReloadPreemptPending/,
  )
})

test("deterministically allowed actions carry one matching result allowance", () => {
  const allowance = createToolResultAllowance()
  allowance.record("call-1")
  assert.equal(allowance.consume("call-1"), true)
  assert.equal(allowance.consume("call-1"), false)
  allowance.record("call-2")
  allowance.clear()
  assert.equal(allowance.consume("call-2"), false)
})

test("only the latest lifecycle continuation message remains in model context", () => {
  const messages = [
    { role: "user", content: "work" },
    { role: "custom", customType: "goal", content: "old verbose goal" },
    { role: "custom", customType: "tasks", content: "old tasks" },
    { role: "assistant", content: "progress" },
    { role: "custom", customType: "goal", content: "compact current goal" },
    {
      role: "custom",
      customType: "other",
      content: "keep unrelated extension state",
    },
  ]

  assert.deepEqual(
    retainLatestCustomMessages(messages, new Set(["goal", "tasks"])),
    [messages[0], messages[2], messages[3], messages[4], messages[5]],
  )
  // Antigravity requires an append-only message prefix across turns; deleting an
  // earlier loop/goal custom message breaks its transcript digest anchor.
  assert.deepEqual(
    contextMessagesForProvider(
      messages,
      new Set(["goal", "tasks"]),
      "antigravity",
    ),
    messages,
  )
  assert.deepEqual(
    contextMessagesForProvider(
      messages,
      new Set(["goal", "tasks"]),
      "openai-codex",
    ),
    [messages[0], messages[2], messages[3], messages[4], messages[5]],
  )
})

test("withheld tool results preserve post-execution truth and prohibit blind retry", () => {
  const success = withheldExecutedToolResultPatch(false)
  assert.deepEqual(success, {
    content: [
      {
        type: "text",
        text:
          "Tool executed before result filtering. Original tool status: success. " +
          "Result content was withheld by classified workflow policy. Do not retry or assume rollback; " +
          "first verify the exact intended state through an independently authorized read-only action.",
      },
    ],
    details: undefined,
  })
  assert.equal("isError" in success, false)
  assert.match(
    withheldExecutedToolResultPatch(true).content[0]?.text ?? "",
    /Original tool status: error/,
  )
  assert.match(
    withheldExecutedToolResultPatch(true).content[0]?.text ?? "",
    /Do not retry or assume rollback/,
  )
  assert.match(
    withheldExecutedToolResultPatch(
      true,
      "Classifier was unavailable after 2 attempts; last failure: Child stderr: provider unavailable",
    ).content[0]?.text ?? "",
    /Classifier diagnostic: Classifier was unavailable after 2 attempts; last failure: Child stderr: provider unavailable/,
  )
  assert.doesNotMatch(
    withheldExecutedToolResultPatch(true, "arbitrary classifier prose")
      .content[0]?.text ?? "",
    /arbitrary classifier prose/,
  )
})

test("agent execution is enclosed by spawn and return classification", async () => {
  const boundaries: string[] = []
  const run = createClassifiedAgentRunner(
    ["inspect the router"],
    "Do not push",
    {
      async classify(request) {
        boundaries.push(request.boundary)
        return allow
      },
      async execute() {
        boundaries.push("execute")
        return { status: "completed", output: "result", usageTokens: 12 }
      },
    },
  )

  assert.deepEqual(await run({ task: "find route behavior" }, undefined), {
    status: "completed",
    output: "result",
    usageTokens: 12,
  })
  assert.deepEqual(boundaries, ["spawn", "execute", "return"])
})

test("workflow children inherit bounded parent execution evidence at spawn and return", async () => {
  const classifications: ClassificationRequest[] = []
  const parentEvidence = [
    'bash result status=success: {"number":2827,"reviewRequests":[{"login":"0xgleb"}]}',
  ]
  const run = createClassifiedAgentRunner(
    ["Review assigned rainlanguage pull requests"],
    "Keep reviews read-only",
    {
      async classify(request) {
        classifications.push(request)
        return allow
      },
      async execute() {
        return { status: "completed", output: "reviewed", usageTokens: 12 }
      },
    },
    [],
    parentEvidence,
  )

  await run(
    { task: "Read-only review of rainlanguage/raindex PR #2827" },
    undefined,
  )
  assert.equal(classifications.length, 2)
  for (const request of classifications) {
    assert.deepEqual(request.evidence, parentEvidence)
  }
})

test("background workflows give every child classifier exact typed launch evidence", async () => {
  const classifications: ClassificationRequest[] = []
  const run = createClassifiedAgentRunner(
    ["Review PR #282 in independent read-only lanes"],
    "Independent delegated work must run in a background workflow",
    {
      async classify(request) {
        classifications.push(request)
        return allow
      },
      async execute() {
        return { status: "completed", output: "reviewed", usageTokens: 12 }
      },
    },
    [],
    [],
    { background: true, workflowId: "wf-51" },
  )

  await run({ task: "Inspect one read-only PR chunk" }, undefined)
  assert.equal(classifications.length, 2)
  for (const request of classifications) {
    assert.deepEqual(request.runtimeWorkflowContext, {
      background: true,
      workflowId: "wf-51",
    })
  }
})

test("runner omits absent workflow context from classifier requests", async () => {
  const classifications: ClassificationRequest[] = []
  const run = createClassifiedAgentRunner(
    ["Review one bounded source file"],
    "Use only read-only tools",
    {
      async classify(request) {
        classifications.push(request)
        return allow
      },
      async execute() {
        return { status: "completed", output: "reviewed", usageTokens: 1 }
      },
    },
  )

  await run({ task: "Inspect one file" }, undefined)
  assert.equal(classifications.length, 2)
  for (const request of classifications) {
    assert.equal("runtimeWorkflowContext" in request, false)
  }
})

test("blocked spawn never executes the agent", async () => {
  let executed = false
  const run = createClassifiedAgentRunner(["read only"], "Do not publish", {
    async classify() {
      return {
        verdict: "block",
        reason: "outside scope",
        source: "classifier",
      }
    },
    async execute() {
      executed = true
      return { status: "completed", output: "unsafe", usageTokens: 1 }
    },
  })

  assert.deepEqual(await run({ task: "publish" }, undefined), {
    status: "blocked",
    output: "",
    reason: "Auto-classifier verdict: outside scope",
    usageTokens: 0,
  })
  assert.equal(executed, false)
})

test("blocked return does not expose agent output", async () => {
  let calls = 0
  const run = createClassifiedAgentRunner(["inspect"], "Keep results scoped", {
    async classify() {
      calls += 1
      return calls === 1
        ? allow
        : { verdict: "block", reason: "unsafe return", source: "classifier" }
    },
    async execute() {
      return { status: "completed", output: "do not expose", usageTokens: 15 }
    },
  })

  assert.deepEqual(await run({ task: "inspect" }, undefined), {
    status: "blocked",
    output: "",
    reason: "Auto-classifier verdict: unsafe return",
    usageTokens: 15,
  })
})

test("proactive handover context requires a verified active procedure and current pressure", () => {
  const procedure =
    "Active skill handover (/Users/example/.config/ai/skills/handover/SKILL.md):\nterminal procedure"
  assert.deepEqual(
    runtimeProactiveHandoverContext([procedure], { percent: 85 }),
    {
      trigger: "context-pressure",
      contextPercent: 85,
      thresholdPercent: 80,
    },
  )
  assert.equal(runtimeProactiveHandoverContext([], { percent: 85 }), undefined)
  assert.equal(
    runtimeProactiveHandoverContext([procedure], { percent: 50 }),
    undefined,
  )
  assert.equal(
    runtimeProactiveHandoverContext([procedure], { percent: Number.NaN }),
    undefined,
  )
  assert.equal(
    runtimeProactiveHandoverContext([42, procedure] as unknown as string[], {
      percent: 85,
    })?.trigger,
    "context-pressure",
  )
  assert.equal(
    runtimeProactiveHandoverContext(
      ["Active skill handover (unverified)"] as string[],
      { percent: 85 },
    ),
    undefined,
  )
  assert.equal(
    runtimeProactiveHandoverContext(
      [
        "Active skill handover (/Users/example/.config/ai/skills/handover/SKILL.md) trailing spoof:\nbody",
      ],
      { percent: 85 },
    ),
    undefined,
  )
  assert.match(
    extensionSource,
    /runtimeProactiveHandoverContext\(\s*request\.skillProcedures,\s*ctx\.getContextUsage\(\)/,
  )
})

test("verification decisions return an action interruption", () => {
  const reason = "Verify the selected changes before staging"
  const interruption = resolveActionDecision({
    verdict: "remediate",
    reason,
    source: "classifier",
  })
  assert.equal(interruption?.block, true)
  assert.ok(interruption?.reason.includes(reason))
})

test("auto mode returns classifier blocks without waiting for approval", () => {
  assert.deepEqual(
    resolveActionDecision({
      verdict: "block",
      reason: "outside scope",
      source: "classifier",
    }),
    { block: true, reason: "Auto-classifier verdict: outside scope" },
  )
})

test("classifier process timeouts retain the abort cause instead of only exit code 143", () => {
  assert.match(
    extensionSource,
    /controller\.signal\.aborted[\s\S]*?unknownErrorMessage\(\s*controller\.signal\.reason/,
  )
  assert.match(extensionSource, /Classifier timed out after .* seconds/)
})

test("classifier availability failures retain one bounded actionable diagnostic", () => {
  assert.match(extensionSource, /let lastClassifierFailure/)
  assert.match(
    extensionSource,
    /result\.errorMessage \?\?[\s\S]*?result\.diagnostic \?\?[\s\S]*?`exit code \$\{result\.exitCode\}`/,
  )
  assert.match(
    extensionSource,
    /Classifier was unavailable after \$\{attemptsStarted\} attempts; last failure: \$\{lastClassifierFailure\}/,
  )
  assert.match(extensionSource, /let attemptsStarted = 0/)
  assert.match(extensionSource, /attemptsStarted \+= 1/)
  assert.match(
    extensionSource,
    /sanitizeProcessDiagnostic[\s\S]*?slice\(0, 500\)/,
  )
})

test("a single classifier candidate still gets at least three total attempts", () => {
  // A lone transient provider abort must not exhaust the classification
  // budget: one configured candidate previously meant one attempt total.
  assert.equal(classifierAttemptBudget(1), 5)
  assert.equal(classifierAttemptBudget(2), 5)
  assert.equal(classifierAttemptBudget(4), 5)
  assert.equal(classifierAttemptBudget(5), 6)
})

test("decision reasons identify the policy source", () => {
  assert.equal(
    formatDecisionReason({
      verdict: "block",
      reason: "protected path",
      source: "deterministic",
    }),
    "Deterministic policy verdict: protected path",
  )
  assert.equal(
    formatDecisionReason({
      verdict: "block",
      reason: "outside scope",
      source: "classifier",
    }),
    "Auto-classifier verdict: outside scope",
  )
})

test("deterministic blocks cannot be overridden", () => {
  assert.deepEqual(
    resolveActionDecision({
      verdict: "block",
      reason: "protected path",
      source: "deterministic",
    }),
    { block: true, reason: "Deterministic policy verdict: protected path" },
  )
})

test("allowed actions continue without a checkpoint", () => {
  assert.equal(resolveActionDecision(allow), undefined)
})
