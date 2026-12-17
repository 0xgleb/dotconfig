import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { Effect } from "effect"
import {
  AGENT_PROCESS_STDIO,
  AgentProcessError,
  agentRequestWithEffectiveCwd,
  buildAgentArguments,
  buildAgentExecutionPlan,
  LOCAL_LANE_PROVIDER,
  localLaneWorkflowRefusal,
  resolveAgentModel as resolveAgentModelEffect,
  resolveWorkflowThinking,
  runAgentExecutionPlan,
  WORKFLOW_CHILD_SYSTEM_PROMPT,
} from "./agent-process.ts"

const run = <T>(effect: Effect.Effect<T, unknown>): T => Effect.runSync(effect)
const resolveAgentModel = (
  ...args: Parameters<typeof resolveAgentModelEffect>
): string | undefined => run(resolveAgentModelEffect(...args))

test("workflow orchestration is refused on the local Ollama lane", () => {
  const refusal = localLaneWorkflowRefusal(LOCAL_LANE_PROVIDER)
  assert.ok(refusal, "local lane must receive a refusal message")
  assert.match(refusal ?? "", /route/i)
  assert.match(refusal ?? "", /agent_registry/)
})

test("workflow orchestration stays available to full-capability providers", () => {
  assert.equal(localLaneWorkflowRefusal("openai-codex"), undefined)
  assert.equal(localLaneWorkflowRefusal("anthropic"), undefined)
  assert.equal(localLaneWorkflowRefusal(undefined), undefined)
})

test("shell-enabled children load Nushell after the classified guard", () => {
  assert.deepEqual(
    run(
      buildAgentArguments(
        {
          task: "inspect",
          tools: ["read", "bash"],
          model: "reviewer",
          thinking: "high",
        },
        "/repo/classified-workflows/index.ts",
      ),
    ),
    [
      "--mode",
      "json",
      "--print",
      "--no-session",
      "--no-extensions",
      "--extension",
      "/repo/classified-workflows/index.ts",
      "--extension",
      "/repo/nushell-default/index.ts",
      "--no-skills",
      "--no-prompt-templates",
      "--no-themes",
      "--no-context-files",
      "--system-prompt",
      WORKFLOW_CHILD_SYSTEM_PROMPT,
      "--tools",
      "read,bash",
      "--model",
      "reviewer",
      "--thinking",
      "high",
      "inspect",
    ],
  )
})

test("workflow children receive a bounded isolated prompt contract", () => {
  const args = run(buildAgentArguments({ task: "inspect" }, "/repo/index.ts"))
  assert.ok(args.includes("--no-context-files"))
  assert.ok(args.includes("--system-prompt"))
  assert.match(WORKFLOW_CHILD_SYSTEM_PROMPT, /batch independent reads/i)
  assert.match(
    WORKFLOW_CHILD_SYSTEM_PROMPT,
    /native grep\/find\/ls.*cwd root.*exact.*path.*bash rg/i,
  )
  assert.match(WORKFLOW_CHILD_SYSTEM_PROMPT, /return.*before exhausting/i)
})

test("workflow execution uses one canonical cwd for the prompt and process", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-workflow-cwd-"))
  const repository = join(root, "repository")
  const worktree = join(repository, "worktree")
  const linkedWorktree = join(root, "linked-worktree")
  try {
    mkdirSync(worktree, { recursive: true })
    symlinkSync(worktree, linkedWorktree)
    const plan = run(
      buildAgentExecutionPlan(
        { task: "Read .tmp/review/pipeline.diff", cwd: linkedWorktree },
        repository,
        "/repo/classified-workflows/index.ts",
      ),
    )
    const systemPrompt =
      plan.args[plan.args.indexOf("--system-prompt") + 1] ?? ""
    assert.equal(plan.cwd, realpathSync(worktree))
    assert.equal(plan.request.cwd, plan.cwd)
    assert.match(
      systemPrompt,
      /source-fixed effective child working directory/i,
    )
    assert.ok(systemPrompt.includes(JSON.stringify(plan.cwd)))
    assert.match(
      systemPrompt,
      /resolve every relative task and tool path from exactly this directory/i,
    )
    assert.match(systemPrompt, /do not rebase.*repository root/i)
    assert.equal(plan.args.at(-1), "Read .tmp/review/pipeline.diff")
    let spawnedArgs: string[] | undefined
    let spawnedCwd: string | undefined
    const result = await runAgentExecutionPlan(plan, async (args, cwd) => {
      spawnedArgs = args
      spawnedCwd = cwd
      return "completed"
    })
    assert.equal(result, "completed")
    assert.equal(spawnedCwd, plan.cwd)
    assert.ok(spawnedArgs)
    assert.equal(
      spawnedArgs[spawnedArgs.indexOf("--system-prompt") + 1],
      systemPrompt,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("workflow cwd validation rejects malformed and nonexistent boundaries", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-workflow-cwd-invalid-"))
  const file = join(root, "not-a-directory")
  writeFileSync(file, "data")
  try {
    for (const cwd of [
      null,
      "",
      "bad\0cwd",
      "x".repeat(4_097),
      file,
      join(root, "missing"),
    ]) {
      const error = run(
        Effect.flip(
          agentRequestWithEffectiveCwd({ task: "inspect", cwd }, root),
        ),
      )
      assert.ok(error instanceof AgentProcessError)
      assert.equal(error.code, "invalid_input")
    }
    const oversizedDefaultError = run(
      Effect.flip(
        agentRequestWithEffectiveCwd({ task: "inspect" }, "x".repeat(4_097)),
      ),
    )
    assert.ok(oversizedDefaultError instanceof AgentProcessError)
    assert.equal(oversizedDefaultError.code, "invalid_input")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("workflow relative cwd resolves against the parent cwd before canonicalization", () => {
  const root = mkdtempSync(join(tmpdir(), "pi-workflow-cwd-relative-"))
  const worktree = join(root, "nested", "worktree")
  try {
    mkdirSync(worktree, { recursive: true })
    const request = run(
      agentRequestWithEffectiveCwd(
        { task: "inspect", cwd: "nested/other/../worktree" },
        root,
      ),
    )
    assert.equal(request.cwd, realpathSync(worktree))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("workflow children activate only requested source tools and not extension control-plane tools", () => {
  const args = run(
    buildAgentArguments(
      { task: "inspect one source", tools: ["read"] },
      "/repo/classified-workflows/index.ts",
    ),
  )
  const selectedTools = args[args.indexOf("--tools") + 1]
  assert.ok(selectedTools)
  assert.equal(selectedTools, "read")
  assert.deepEqual(
    args.filter(arg => arg.endsWith("/index.ts")),
    ["/repo/classified-workflows/index.ts"],
  )
  for (const tool of ["workflow", "workflow_audit", "artifact_provenance"]) {
    assert.equal(selectedTools.split(",").includes(tool), false)
  }
})

test("structured workflow children receive an explicit JSON-only contract", () => {
  const args = run(
    buildAgentArguments(
      { task: "inspect", schema: { type: "object", required: ["findings"] } },
      "/repo/index.ts",
    ),
  )
  assert.match(
    args.at(-1) ?? "",
    /Return only valid JSON matching this JSON Schema/,
  )
  assert.match(args.at(-1) ?? "", /\"required\":\[\"findings\"\]/)
})

test("workflow default resolution crosses to another tier provider when openai is absent", () => {
  const available = [
    { provider: "zai", id: "glm-5.3", name: "GLM 5.3" },
    { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
    {
      provider: "anthropic",
      id: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
    },
  ]
  assert.equal(resolveAgentModel(undefined, "zai", available), "zai/glm-5.3")
})

test("workflow review focus resolves through the light tier across providers", () => {
  const available = [
    { provider: "zai", id: "glm-5.3", name: "GLM 5.3" },
    { provider: "zai", id: "glm-5.3-flash", name: "GLM 5.3 Flash" },
  ]
  assert.equal(
    resolveAgentModel("fable", "zai", available),
    "zai/glm-5.3-flash",
  )
})

test("workflow children accept an explicit latest-series tier model from any provider", () => {
  const available = [{ provider: "zai", id: "glm-5.3", name: "GLM 5.3" }]
  assert.equal(
    resolveAgentModel("zai/glm-5.3", "zai", [
      { provider: "zai", id: "glm-5.3", name: "GLM 5.3" },
    ]),
    "zai/glm-5.3",
  )
  assert.throws(
    () =>
      resolveAgentModel("openai-codex/gpt-5.5-mini", "zai", [
        { provider: "openai-codex", id: "gpt-5.5-mini", name: "GPT 5.5 Mini" },
        { provider: "zai", id: "glm-5.3", name: "GLM 5.3" },
      ]),
    /latest-series tier model/i,
  )
})

test("workflow model preflight resolves only authenticated available providers", () => {
  const available = [
    { provider: "openai-codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra" },
    { provider: "openai-codex", id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
    { provider: "openai-codex", id: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
    {
      provider: "anthropic",
      id: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
    },
    {
      provider: "anthropic",
      id: "claude-sonnet-4-5-20250929",
      name: "Claude Sonnet 4.5",
    },
  ]
  assert.equal(
    resolveAgentModel("gpt-6.3-astra", "openai-codex", available),
    "openai-codex/gpt-6.3-astra",
  )
  assert.equal(
    resolveAgentModel("openai/gpt-6.3-astra", "openai-codex", available),
    "openai-codex/gpt-6.3-astra",
  )
  for (const legacyMini of [
    "gpt-5.4-mini",
    "openai/gpt-5.4-mini",
    "openai-codex/gpt-5.4-mini",
  ]) {
    assert.throws(
      () =>
        resolveAgentModel(legacyMini, "openai-codex", [
          ...available,
          {
            provider: "openai-codex",
            id: "gpt-5.4-mini",
            name: "GPT-5.4 Mini",
          },
        ]),
      /latest-series tier model/i,
      "legacy pre-5.6 mini requests must be rejected, not silently remapped",
    )
  }
  assert.throws(
    () => resolveAgentModel("other/gpt-5.4-mini", "openai-codex", available),
    /unavailable or has no configured authentication/i,
  )
  assert.throws(
    () =>
      resolveAgentModel("openai/gpt-5.6-missing", "openai-codex", available),
    /unavailable or has no configured authentication/i,
  )
  assert.throws(
    () => resolveAgentModel("other/gpt-5.6-sol", "openai-codex", available),
    /unavailable or has no configured authentication/i,
  )
  assert.equal(
    resolveAgentModel("fable", "openai-codex", available),
    "openai-codex/gpt-6.3-astra",
  )
  assert.equal(
    resolveAgentModel("sonnet", "openai-codex", available),
    "openai-codex/gpt-6.3-astra",
  )
  assert.equal(
    resolveAgentModel("opus", "openai-codex", available),
    "openai-codex/gpt-6.3-astra",
  )
  assert.throws(
    () =>
      resolveAgentModel(
        "anthropic/claude-sonnet-4-6",
        "openai-codex",
        available,
      ),
    /external claude -p subscription lane/i,
  )
  assert.equal(
    resolveAgentModel(undefined, "openai-codex", available),
    "openai-codex/gpt-6.3-astra",
  )
  assert.throws(
    () => resolveAgentModel(undefined, "anthropic", available),
    /cannot inherit Anthropic API models/i,
  )
  assert.throws(
    () => resolveAgentModel("amazon-bedrock/sonnet", "openai-codex", available),
    /external claude -p subscription lane/i,
  )
  assert.throws(
    () =>
      resolveAgentModel("fable", "openai-codex", [
        { provider: "openai-codex", id: "gpt-5.6-sol" },
      ]),
    /No light-tier workflow model is authenticated/i,
  )
  assert.throws(
    () => resolveAgentModel("nonexistent", "openai-codex", available),
    /inherit the parent/i,
  )
})

test("workflow reasoning defaults follow the selected model tier", () => {
  assert.equal(
    resolveWorkflowThinking(undefined, "openai-codex/gpt-5.6-terra"),
    "medium",
  )
  assert.equal(
    resolveWorkflowThinking(undefined, "openai-codex/gpt-6.3-astra"),
    "high",
  )
  assert.equal(
    resolveWorkflowThinking("xhigh", "openai-codex/gpt-5.6-terra"),
    "xhigh",
  )
})

test("JSON workflow children stay hidden behind captured pipes", () => {
  assert.deepEqual(AGENT_PROCESS_STDIO, ["ignore", "pipe", "pipe"])
  assert.equal(
    run(buildAgentArguments({ task: "inspect" }, "/repo/index.ts")).includes(
      "json",
    ),
    true,
  )
})

test("workflow children normalize comma-delimited tools at the process boundary", () => {
  const args = run(
    buildAgentArguments(
      { task: "inspect", tools: "read,grep,find,ls" },
      "/repo/index.ts",
    ),
  )
  assert.equal(args[args.indexOf("--tools") + 1], "read,grep,find,ls")
})

test("workflow children reject unsupported tools and enumerate their actual capabilities", () => {
  const supported = ["read", "grep", "find", "ls", "bash", "edit", "write"]
  for (const unsupported of ["unknown", "browser"]) {
    assert.throws(
      () =>
        run(
          buildAgentArguments(
            { task: "inspect", tools: ["read", unsupported] },
            "/repo/index.ts",
          ),
        ),
      /unsupported tool; supported child tools: read, grep, find, ls, bash, edit, write\. Parent extension tools are not inherited\./,
    )
  }
  for (const tool of supported) {
    const args = run(
      buildAgentArguments({ task: "inspect", tools: [tool] }, "/repo/index.ts"),
    )
    assert.equal(args[args.indexOf("--tools") + 1], tool)
  }
})
