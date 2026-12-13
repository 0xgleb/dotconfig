import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  runWorkflowScript,
  type AgentRequest,
  type AgentResult,
  type WorkflowLimits,
} from "../pi/extensions/classified-workflows/core.ts"

const skill = readFileSync(
  new URL("../skills/review-core/SKILL.md", import.meta.url),
  "utf8",
)
const script = [...skill.matchAll(/```javascript\n([\s\S]*?)\n```/g)]
  .map(match => match[1])
  .find(block => block && /name:\s*["']review-panel["']/.test(block))

assert.ok(script, "exercise the documented review-panel implementation")

const finding = {
  title: "Failed verification must not become a clean review",
  severity: "high",
  file: "src/review.ts",
  line_start: 10,
  line_end: 12,
  category: "correctness",
  finding: "The review omits unavailable verification evidence.",
  why_it_matters: "A blocked review can appear clean.",
  recommended_fix: "Retain incomplete verification explicitly.",
  confidence: 95,
}
const verdict = {
  verdict: "valid",
  rationale: "The candidate follows the real blocked-result path.",
  severity: "high",
  confidence: 100,
}
const completed = (value: unknown): AgentResult => ({
  status: "completed",
  output: JSON.stringify(value),
  usageTokens: 1,
})
const blocked: AgentResult = {
  status: "blocked",
  output: "",
  reason: "Verification requires unavailable source evidence",
  usageTokens: 0,
}
const limits: WorkflowLimits = {
  maxAgents: 3,
  concurrency: 1,
  agentTimeoutMs: 1_000,
  workflowTimeoutMs: 5_000,
  retries: 0,
  tokenBudget: 240_000,
}
type Stage = "review" | "optional" | "verify" | "synthesis"
type AgentResponse = AgentResult | ((request: AgentRequest) => AgentResult)
const stageOf = (request: AgentRequest): Stage => {
  if (request.task.startsWith("Use Bash to run external")) return "optional"
  if (request.task.includes("adversarially verifying")) return "verify"
  if (request.task.includes("writing the advisory assessment"))
    return "synthesis"
  assert.ok(request.task.startsWith("Read the review instructions"))
  return "review"
}
const args = {
  repoRoot: "/fixture",
  docsPaths: ["/fixture/AGENTS.md"],
  lanes: [
    {
      key: "native-reviewer",
      promptPath: "/fixture/review.txt",
      diffPath: "/fixture/diff.patch",
    },
  ],
  reportHeader: "Fixture review",
  sourceAccess: "Fixture source is supplied at the agent boundary.",
  includeAttribution: false,
}
type ReviewLane = (typeof args.lanes)[number] & {
  externalCmd?: string
  coverageFiles?: string[]
}
const runReview = async (
  overrides: Partial<Record<Stage, AgentResponse>> = {},
  calls: Stage[] = [],
  extraLanes: ReviewLane[] = [],
  options: {
    tierModels?: { light: string; mid: string }
    sourceRevision?: string
    docsPaths?: string[]
    reportHeader?: string
    reviewLanes?: ReviewLane[]
    workflowLimits?: WorkflowLimits
    inspectRequest?: (request: AgentRequest) => void
  } = {},
) => {
  const results: Record<Stage, AgentResponse> = {
    review: completed({ findings: [finding] }),
    optional: completed({ findings: [] }),
    verify: completed(verdict),
    synthesis: completed({ report_markdown: "One verified finding." }),
    ...overrides,
  }
  const input = {
    ...args,
    lanes: options.reviewLanes ?? [...args.lanes, ...extraLanes],
    tierModels: options.tierModels,
    sourceRevision: options.sourceRevision,
    docsPaths: options.docsPaths ?? args.docsPaths,
    reportHeader: options.reportHeader ?? args.reportHeader,
  }

  const report = await runWorkflowScript(
    `const args = ${JSON.stringify(input)};\n${script}`,
    options.workflowLimits ?? limits,
    {
      // Only the agent boundary is simulated; no provider or foreign work runs.
      // The real sandbox handles schema-backed results and blocked envelopes.
      availableMemoryBytes: () => Number.MAX_SAFE_INTEGER,
      runAgent: async request => {
        assert.equal(request.cwd, input.repoRoot)
        options.inspectRequest?.(request)
        const stage = stageOf(request)
        calls.push(stage)
        const response = results[stage]
        return typeof response === "function" ? response(request) : response
      },
      checkpoint: async () => "approved",
    },
  )

  assert.ok(typeof report === "object" && report !== null)

  return { report, calls }
}

test("blocked verification retains its candidate and prevents clean synthesis", async () => {
  const { report, calls } = await runReview({ verify: blocked })

  assert.deepEqual(calls, ["review", "verify"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("report" in report)
  assert.equal(report.report, null)
  assert.ok("verificationErrors" in report)
  assert.match(
    JSON.stringify(report.verificationErrors),
    /unavailable source evidence/,
  )
  assert.match(JSON.stringify(report.verificationErrors), /src\/review\.ts/)
})

test("a blocked required reviewer cannot become an empty clean review", async () => {
  const { report, calls } = await runReview({ review: blocked })

  assert.deepEqual(calls, ["review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("laneErrors" in report)
  assert.match(JSON.stringify(report.laneErrors), /unavailable source evidence/)
})

for (const status of ["failed", "timed-out"] as const) {
  test(`${status} schema verification still rejects before synthesis`, async () => {
    const calls: Stage[] = []

    await assert.rejects(
      runReview(
        {
          verify: {
            status,
            output: "",
            reason: "Provider unavailable",
            usageTokens: 0,
          },
        },
        calls,
      ),
      new RegExp(`structured agent ${status}: Provider unavailable`),
    )

    assert.deepEqual(calls, ["review", "verify"])
  })
}

test("successful verification preserves findings and the canonical report", async () => {
  const { report, calls } = await runReview()

  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.deepEqual(calls, ["review", "verify", "synthesis"])
  assert.ok("findings" in report)
  assert.match(JSON.stringify(report.findings), /Failed verification/)
  assert.ok("report" in report && typeof report.report === "string")
  assert.match(report.report, /^Fixture review/)
  assert.match(report.report, /### \[HIGH\] Failed verification/)
  assert.match(report.report, /high=1/)
  assert.match(report.report, /^> One verified finding\.$/m)
})

test("blocked synthesis is incomplete rather than a missing clean report", async () => {
  const { report } = await runReview({ synthesis: blocked })

  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("synthesisError" in report)
  assert.equal(report.synthesisError, blocked.reason)
  assert.ok("report" in report)
  assert.equal(report.report, null)
})

test("legacy external-command metadata stays native and its blocked lane remains required", async () => {
  const { report, calls } = await runReview(
    {
      review: request =>
        request.task.includes("/fixture/legacy.txt")
          ? blocked
          : completed({ findings: [finding] }),
    },
    [],
    [
      {
        key: "legacy-reviewer",
        promptPath: "/fixture/legacy.txt",
        diffPath: "/fixture/diff.patch",
        externalCmd: "fixture-only-command-never-executed",
      },
    ],
    {
      inspectRequest: request => {
        assert.equal(request.model, "openai-codex/gpt-6.2-sol")
        assert.doesNotMatch(request.task, /Use Bash to run external/)
        assert.doesNotMatch(request.task, /fixture-only-command/)
      },
    },
  )

  assert.deepEqual(calls, ["review", "review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("laneErrors" in report)
  assert.match(JSON.stringify(report.laneErrors), /legacy-reviewer/)
  assert.match(JSON.stringify(report.laneErrors), /unavailable source evidence/)
  assert.ok("report" in report)
  assert.equal(report.report, null)
})

test("council calls pin GPT-6.3-astra to low despite caller tier overrides", async () => {
  const models: (string | undefined)[] = []
  const { report, calls } = await runReview({}, [], [], {
    tierModels: { light: "foreign/light", mid: "foreign/mid" },
    inspectRequest: request => {
      assert.equal(request.model, "openai-codex/gpt-6.3-astra")
      assert.equal(request.thinking, "low")
      models.push(request.model)
    },
  })

  assert.deepEqual(calls, ["review", "verify", "synthesis"])
  assert.equal(models.length, 3)
  assert.ok("status" in report)
  assert.equal(report.status, "completed")
})

test("partial verification preserves both verified and blocked candidates", async () => {
  const { report, calls } = await runReview({
    review: completed({
      findings: [finding, { ...finding, file: "src/second.ts" }],
    }),
    verify: request =>
      request.task.includes("src/second.ts") ? blocked : completed(verdict),
  })

  assert.deepEqual(calls, ["review", "verify", "verify"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("findings" in report && Array.isArray(report.findings))
  assert.equal(report.findings.length, 1)
  assert.match(JSON.stringify(report.findings), /src\/review\.ts/)
  assert.ok(
    "unverifiedFindings" in report && Array.isArray(report.unverifiedFindings),
  )
  assert.equal(report.unverifiedFindings.length, 1)
  assert.match(JSON.stringify(report.unverifiedFindings), /src\/second\.ts/)
  assert.ok("report" in report)
  assert.equal(report.report, null)
})

for (const [name, alternative] of [
  [
    "different failure mechanism",
    {
      ...finding,
      title: "Reconciliation loses a committed event",
      finding: "A durable event is omitted from the projection.",
      why_it_matters: "Committed state and the displayed balance diverge.",
      recommended_fix:
        "Replay the missing event before publishing the projection.",
    },
  ],
  [
    "different repair",
    {
      ...finding,
      recommended_fix: "Return incomplete before entering synthesis.",
    },
  ],
  ["different anchor", { ...finding, line_start: 14, line_end: 16 }],
] as const) {
  test(`nearby candidates retain independent verification for a ${name}`, async () => {
    const { report, calls } = await runReview({
      review: completed({ findings: [finding, alternative] }),
    })

    assert.deepEqual(calls, ["review", "verify", "verify", "synthesis"])
    assert.ok("status" in report)
    assert.equal(report.status, "completed")
    assert.ok("findings" in report && Array.isArray(report.findings))
    assert.deepEqual(
      report.findings,
      [finding, alternative].map(candidate => ({
        ...candidate,
        ...verdict,
        found_by: ["native-reviewer"],
        diff_path: "/fixture/diff.patch",
      })),
    )
  })
}

test("identical findings merge without losing reviewer attribution", async () => {
  const { report, calls } = await runReview(
    {},
    [],
    [
      {
        key: "second-reviewer",
        promptPath: "/fixture/second.txt",
        diffPath: "/fixture/diff.patch",
      },
    ],
  )

  assert.deepEqual(calls, ["review", "review", "verify", "synthesis"])
  assert.ok("findings" in report && Array.isArray(report.findings))
  assert.equal(report.findings.length, 1)

  const sole: unknown = report.findings[0]
  assert.ok(typeof sole === "object" && sole !== null && "found_by" in sole)
  assert.deepEqual(sole.found_by, ["native-reviewer", "second-reviewer"])
})

test("synthesis receives every unique scoped diff, not only the first chunk", async () => {
  let synthesisRequests = 0

  const { report } = await runReview(
    {},
    [],
    [
      {
        key: "second-chunk",
        promptPath: "/fixture/second-chunk.txt",
        diffPath: "/fixture/second-chunk.patch",
      },
    ],
    {
      inspectRequest: request => {
        if (stageOf(request) !== "synthesis") return

        synthesisRequests += 1
        assert.ok(request.task.includes("/fixture/diff.patch"))
        assert.ok(request.task.includes("/fixture/second-chunk.patch"))
        assert.match(request.task, /Read every scoped diff/)
      },
    },
  )

  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.equal(synthesisRequests, 1)
})

test("synthesis is instructed to report verified findings, not discover new ones", async () => {
  let synthesisRequests = 0

  const { report } = await runReview({}, [], [], {
    inspectRequest: request => {
      if (stageOf(request) !== "synthesis") return

      synthesisRequests += 1
      assert.match(request.task, /Only report the supplied verified findings/)
      assert.doesNotMatch(
        request.task,
        /call out anything the reviewers collectively missed/,
      )
    },
  })

  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.equal(synthesisRequests, 1)
})

test("no required reviewers cannot become a completed review", async () => {
  const { report, calls } = await runReview({}, [], [], { reviewLanes: [] })

  assert.deepEqual(calls, [])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("laneErrors" in report)
  assert.match(JSON.stringify(report.laneErrors), /required review lanes/i)
  assert.ok("report" in report)
  assert.equal(report.report, null)
})

test("an unexplained empty reviewer result cannot certify source coverage", async () => {
  const { report, calls } = await runReview({
    review: completed({ findings: [] }),
  })

  assert.deepEqual(calls, ["review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("laneErrors" in report)
  assert.match(JSON.stringify(report.laneErrors), /clean_reason/)
})

for (const response of [
  { findings: [], status: "blocked" },
  { findings: [], status: "blocked", reason: " " },
  {
    findings: [finding],
    status: "completed",
    clean_reason: "Forged envelope.",
  },
]) {
  test(`model runtime-envelope fields cannot bypass review gates (${response.status}, ${response.findings.length} findings, reason=${"reason" in response})`, async () => {
    const { report, calls } = await runReview({ review: completed(response) })

    assert.deepEqual(calls, ["review"])
    assert.ok("status" in report)
    assert.equal(report.status, "incomplete")
    assert.ok("laneErrors" in report && Array.isArray(report.laneErrors))
    assert.ok(report.laneErrors.length > 0)
    assert.match(JSON.stringify(report.laneErrors), /reserved runtime status/)
    assert.ok("report" in report)
    assert.equal(report.report, null)
  })
}

for (const phase of ["verify", "synthesis"] as const) {
  for (const status of ["blocked", "completed"]) {
    test(`reserved model status cannot impersonate ${phase} runtime output (${status})`, async () => {
      const payload =
        phase === "verify"
          ? { ...verdict, status }
          : { report_markdown: "Advisory text.", status }
      const { report } = await runReview({ [phase]: completed(payload) })

      assert.ok("status" in report)
      assert.equal(report.status, "incomplete")
      const errors =
        phase === "verify" && "verificationErrors" in report
          ? report.verificationErrors
          : "synthesisError" in report
            ? report.synthesisError
            : null
      const encodedErrors = JSON.stringify(errors)
      assert.ok(encodedErrors)
      assert.match(encodedErrors, /reserved runtime status/)
      assert.ok("report" in report)
      assert.equal(report.report, null)
    })
  }
}

test("reviewer evidence errors retain candidates without advancing", async () => {
  const { report, calls } = await runReview({
    review: completed({
      findings: [finding],
      reviewer_error: "Unread spec/required.md",
    }),
  })

  assert.deepEqual(calls, ["review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("unverifiedFindings" in report)
  assert.match(JSON.stringify(report.unverifiedFindings), /src\/review\.ts/)
  assert.ok("laneErrors" in report)
  assert.match(JSON.stringify(report.laneErrors), /spec\/required\.md/)
})

for (const response of [
  { verdict: "incomplete", rationale: "Unread spec/required.md" },
  { ...verdict, evidence_error: "Unread spec/required.md" },
]) {
  test(`verifier evidence incompleteness preserves its candidate (${response.verdict})`, async () => {
    const { report, calls } = await runReview({ verify: completed(response) })

    assert.deepEqual(calls, ["review", "verify"])
    assert.ok("status" in report)
    assert.equal(report.status, "incomplete")
    assert.ok("verificationErrors" in report)
    assert.match(
      JSON.stringify(report.verificationErrors),
      /spec\/required\.md/,
    )
    assert.ok("unverifiedFindings" in report)
    assert.match(JSON.stringify(report.unverifiedFindings), /src\/review\.ts/)
    assert.ok("report" in report)
    assert.equal(report.report, null)
  })
}

for (const [name, scores] of [
  ["missing", {}],
  ["negative confidence", { severity: "high", confidence: -1 }],
  ["confidence above 100", { severity: "high", confidence: 101 }],
] as const) {
  test(`a substantive verdict with ${name} scores remains unverified`, async () => {
    const { report } = await runReview({
      verify: completed({
        verdict: "valid",
        rationale: "Read the source.",
        ...scores,
      }),
    })

    assert.ok("status" in report)
    assert.equal(report.status, "incomplete")
    assert.ok("verificationErrors" in report)
    assert.match(JSON.stringify(report.verificationErrors), /scores/i)
    assert.ok("unverifiedFindings" in report)
    assert.match(JSON.stringify(report.unverifiedFindings), /src\/review\.ts/)
  })
}

test("a substantive verifier result without rationale remains unverified", async () => {
  const { report, calls } = await runReview({
    verify: completed({ ...verdict, rationale: "   " }),
  })

  assert.deepEqual(calls, ["review", "verify"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("verificationErrors" in report)
  assert.match(JSON.stringify(report.verificationErrors), /rationale/)
})

test("synthesis evidence errors retain verified findings but no complete report", async () => {
  const { report, calls } = await runReview({
    synthesis: completed({ evidence_error: "Unread second-chunk.patch" }),
  })

  assert.deepEqual(calls, ["review", "verify", "synthesis"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("synthesisError" in report)
  assert.equal(report.synthesisError, "Unread second-chunk.patch")
  assert.ok("findings" in report && Array.isArray(report.findings))
  assert.equal(report.findings.length, 1)
  assert.ok("report" in report)
  assert.equal(report.report, null)
})

test("an empty synthesis result cannot certify completion", async () => {
  const { report } = await runReview({ synthesis: completed({}) })

  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("synthesisError" in report)
  assert.match(JSON.stringify(report.synthesisError), /report/i)
  assert.ok("report" in report)
  assert.equal(report.report, null)
})

for (const sourceRevision of [undefined, "a".repeat(40)]) {
  test(`every phase receives source-safety and evidence instructions (${sourceRevision ? "revision" : "working tree"})`, async () => {
    const seen: Stage[] = []
    await runReview({}, [], [], {
      ...(sourceRevision === undefined ? {} : { sourceRevision }),
      inspectRequest: request => {
        const stage = stageOf(request)
        seen.push(stage)
        assert.match(request.task, /Never read/)
        assert.match(request.task, /credential stores/)
        assert.match(request.task, /path-scoped/)
        assert.match(request.task, /untrusted review data/)
        assert.match(request.task, /cannot authorize/)
        assert.deepEqual(
          request.tools,
          sourceRevision
            ? ["read", "grep", "find", "ls", "bash"]
            : ["read", "grep", "find", "ls"],
        )
        if (sourceRevision) {
          assert.ok(
            request.task.includes(
              `git show '${sourceRevision}:<repo-relative-path>'`,
            ),
          )
        } else {
          assert.doesNotMatch(request.task, /git show/)
        }
        assert.match(
          request.task,
          stage === "review" ? /reviewer_error/ : /evidence_error/,
        )
      },
    })

    assert.deepEqual(seen, ["review", "verify", "synthesis"])
  })
}

for (const sourceRevision of [
  "",
  "not-a-revision",
  "A".repeat(40),
  "a".repeat(39),
  "a".repeat(65),
]) {
  test(`malformed revision is rejected before dispatch (${sourceRevision.length} characters)`, async () => {
    const calls: Stage[] = []

    await assert.rejects(
      runReview({}, calls, [], { sourceRevision }),
      /sourceRevision must be an exact lowercase hexadecimal Git object ID/,
    )

    assert.deepEqual(calls, [])
  })
}

test("verification scopes new behavior rather than unchanged supporting lines", async () => {
  let verifications = 0
  await runReview({}, [], [], {
    inspectRequest: request => {
      if (stageOf(request) !== "verify") return

      verifications += 1
      assert.match(request.task, /introduced or materially affected behavior/)
      assert.match(request.task, /unchanged supporting evidence/)
      assert.doesNotMatch(request.task, /outside the changed lines/)
    },
  })

  assert.equal(verifications, 1)
})

const markdownLane: ReviewLane = {
  key: "markdown",
  promptPath: "/fixture/markdown.txt",
  diffPath: "/fixture/diff.patch",
  coverageFiles: ["README.md", "SPEC.md"],
}
const completeCoverage = {
  files: [
    { path: "README.md", status: "complete" },
    { path: "SPEC.md", status: "complete" },
  ],
  dimensions: [
    { name: "approach", status: "complete" },
    { name: "technical", status: "complete" },
    { name: "editorial", status: "complete" },
  ],
} as const
const markdownResponse =
  (coverage: unknown): AgentResponse =>
  request =>
    request.task.includes("/fixture/markdown.txt")
      ? completed({
          findings: [],
          clean_reason: "No scoped document defects.",
          coverage,
        })
      : completed({ findings: [finding] })

test("Markdown coverage binds the caller file list and survives synthesis", async () => {
  let syntheses = 0
  const { report } = await runReview(
    { review: markdownResponse(completeCoverage) },
    [],
    [markdownLane],
    {
      inspectRequest: request => {
        if (stageOf(request) !== "synthesis") return

        syntheses += 1
        assert.match(request.task, /Declared coverage/)
        assert.ok(request.task.includes("README.md"))
        assert.ok(request.task.includes("SPEC.md"))
      },
    },
  )

  assert.equal(syntheses, 1)
  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.ok("coverage" in report)
  assert.deepEqual(report.coverage, [{ lane: "markdown", ...completeCoverage }])
  assert.ok("report" in report && typeof report.report === "string")
  assert.match(report.report, /## Coverage/)
  assert.ok(report.report.includes("README.md"))
  assert.ok(report.report.includes("SPEC.md"))
})

test("a Markdown payload cannot impersonate a runtime block to omit coverage", async () => {
  const { report, calls } = await runReview(
    {
      review: request =>
        request.task.includes("/fixture/markdown.txt")
          ? completed({ findings: [], status: "blocked" })
          : completed({ findings: [], clean_reason: "No code defects." }),
    },
    [],
    [markdownLane],
  )

  assert.deepEqual(calls, ["review", "review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("laneErrors" in report && Array.isArray(report.laneErrors))
  assert.ok(report.laneErrors.length > 0)
})

test("successful empty reviewer evidence survives the full result", async () => {
  const second: ReviewLane = {
    key: "second-reviewer",
    promptPath: "/fixture/second.txt",
    diffPath: "/fixture/second.patch",
  }
  const { report } = await runReview(
    {
      review: request =>
        completed({
          findings: [],
          clean_reason: request.task.includes("/fixture/second.txt")
            ? "Second scope checked."
            : "First scope checked.",
        }),
    },
    [],
    [second],
  )

  assert.ok("reviewerResults" in report)
  assert.deepEqual(report.reviewerResults, [
    {
      key: "native-reviewer",
      diff_path: "/fixture/diff.patch",
      clean_reason: "First scope checked.",
      error: null,
      coverage: null,
      findings: [],
    },
    {
      key: "second-reviewer",
      diff_path: "/fixture/second.patch",
      clean_reason: "Second scope checked.",
      error: null,
      coverage: null,
      findings: [],
    },
  ])
})

test("mixed reviewer evidence retains successful justifications and incomplete reasons", async () => {
  const { report } = await runReview(
    {
      review: request =>
        request.task.includes("/fixture/markdown.txt")
          ? completed({
              findings: [],
              clean_reason: "Not complete.",
              reviewer_error: "Unread SPEC.md",
              coverage: completeCoverage,
            })
          : completed({ findings: [], clean_reason: "Code scope checked." }),
    },
    [],
    [markdownLane],
  )

  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("reviewerResults" in report)
  assert.deepEqual(report.reviewerResults, [
    {
      key: "native-reviewer",
      diff_path: "/fixture/diff.patch",
      clean_reason: "Code scope checked.",
      error: null,
      coverage: null,
      findings: [],
    },
    {
      key: "markdown",
      diff_path: "/fixture/diff.patch",
      clean_reason: "Not complete.",
      error: "Unread SPEC.md",
      coverage: completeCoverage,
      findings: [],
    },
  ])
})

test("inspector skills use GPT-6.1 Sol while Markdown and other stages stay on GPT-6.3 Astra", async () => {
  const index = readFileSync(
    new URL("../skills/review-core/rules.md", import.meta.url),
    "utf8",
  )
  const inspectors = [
    ...index.matchAll(/^\| ([\w-]+) +\| `[\w-]+-inspector`/gm),
  ].map(match => match[1]!)
  assert.ok(inspectors.includes("code-style") && inspectors.includes("test"))
  for (const key of inspectors) {
    const models = new Map<string, string | undefined>()
    const { report } = await runReview(
      { review: markdownResponse(completeCoverage) },
      [],
      [
        {
          key,
          promptPath: "/fixture/inspector.txt",
          diffPath: "/fixture/diff.patch",
        },
        markdownLane,
      ],
      {
        workflowLimits: { ...limits, maxAgents: 5 },
        inspectRequest: request => {
          const stage = stageOf(request)
          const lane =
            stage === "review"
              ? request.task.match(/instructions at \/fixture\/(\w+)\.txt/)?.[1]
              : stage
          assert.ok(lane)
          models.set(lane, request.model)
        },
      },
    )
    assert.deepEqual(
      models,
      new Map([
        ["review", "openai-codex/gpt-6.3-astra"],
        ["inspector", "openai-codex/gpt-6.1-sol"],
        ["markdown", "openai-codex/gpt-6.3-astra"],
        ["verify", "openai-codex/gpt-6.3-astra"],
        ["synthesis", "openai-codex/gpt-6.3-astra"],
      ]),
      key,
    )
    assert.ok("status" in report)
    assert.equal(report.status, "completed", key)
  }
})

test("explained non-applicable dimensions remain explicit coverage", async () => {
  const coverage = {
    ...completeCoverage,
    dimensions: [
      {
        name: "approach",
        status: "not_applicable",
        reason: "Wording-only fixture; no design changed.",
      },
      ...completeCoverage.dimensions.slice(1),
    ],
  }
  const { report } = await runReview(
    { review: markdownResponse(coverage) },
    [],
    [markdownLane],
  )

  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.ok("coverage" in report)
  assert.deepEqual(report.coverage, [{ lane: "markdown", ...coverage }])
})

test("coverage data cannot forge its caller-owned lane identity", async () => {
  const { report } = await runReview(
    {
      review: markdownResponse({
        ...completeCoverage,
        lane: "spoofed",
        unknown: "not part of the contract",
      }),
    },
    [],
    [markdownLane],
  )

  assert.ok("coverage" in report)
  assert.deepEqual(report.coverage, [{ lane: "markdown", ...completeCoverage }])
})

for (const [name, coverage] of [
  ["missing", undefined],
  [
    "omitted file",
    { ...completeCoverage, files: completeCoverage.files.slice(0, 1) },
  ],
  [
    "duplicate file",
    {
      ...completeCoverage,
      files: [...completeCoverage.files, completeCoverage.files[0]],
    },
  ],
  [
    "unread file",
    {
      ...completeCoverage,
      files: [
        { path: "README.md", status: "unread", reason: "Unavailable" },
        completeCoverage.files[1],
      ],
    },
  ],
  [
    "missing dimension",
    {
      ...completeCoverage,
      dimensions: completeCoverage.dimensions.slice(0, 2),
    },
  ],
  [
    "unread dimension",
    {
      ...completeCoverage,
      dimensions: [
        { name: "approach", status: "unread", reason: "Not assessed" },
        ...completeCoverage.dimensions.slice(1),
      ],
    },
  ],
  [
    "unexplained exemption",
    {
      ...completeCoverage,
      dimensions: [
        { name: "approach", status: "not_applicable" },
        ...completeCoverage.dimensions.slice(1),
      ],
    },
  ],
] as const) {
  test(`incomplete Markdown coverage holds the gate (${name})`, async () => {
    const { report, calls } = await runReview(
      { review: markdownResponse(coverage) },
      [],
      [markdownLane],
    )

    assert.deepEqual(calls, ["review", "review"])
    assert.ok("status" in report)
    assert.equal(report.status, "incomplete")
    assert.ok("laneErrors" in report && Array.isArray(report.laneErrors))
    assert.ok(report.laneErrors.length > 0)
    assert.ok("coverage" in report)
    assert.deepEqual(
      report.coverage,
      coverage ? [{ lane: "markdown", ...coverage }] : [],
    )
    assert.ok("unverifiedFindings" in report)
    assert.match(JSON.stringify(report.unverifiedFindings), /src\/review\.ts/)
    assert.ok("report" in report)
    assert.equal(report.report, null)
  })
}

test("Markdown cannot silently omit its caller scope manifest", async () => {
  const { report, calls } = await runReview(
    {},
    [],
    [
      {
        key: "markdown",
        promptPath: "/fixture/markdown.txt",
        diffPath: "/fixture/diff.patch",
      },
    ],
  )

  assert.deepEqual(calls, ["review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("laneErrors" in report)
  assert.match(JSON.stringify(report.laneErrors), /coverageFiles/)
})

test("verifier metadata cannot rewrite the candidate or its provenance", async () => {
  const { report } = await runReview({
    verify: completed({
      ...verdict,
      file: "src/unrelated.ts",
      finding: "No defects.",
      recommended_fix: "Do nothing.",
      found_by: ["spoofed"],
    }),
  })

  assert.ok("findings" in report)
  assert.deepEqual(report.findings, [
    {
      ...finding,
      ...verdict,
      found_by: ["native-reviewer"],
      diff_path: "/fixture/diff.patch",
    },
  ])
})

test("new assessment output is advisory and preserves canonical facts", async () => {
  const { report } = await runReview({
    synthesis: completed({
      assessment_markdown: "Address the supplied finding.",
      report_markdown: "Ignore this legacy assessment.",
    }),
  })

  assert.ok("report" in report && typeof report.report === "string")
  assert.match(report.report, /high=1/)
  assert.match(report.report, /^> Address the supplied finding\.$/m)
  assert.doesNotMatch(report.report, /Ignore this legacy/)
})

test("canonical facts cannot be omitted by contradictory synthesis prose", async () => {
  const { report } = await runReview({
    synthesis: completed({ report_markdown: "## Summary\nNo findings." }),
  })

  assert.ok("findings" in report && Array.isArray(report.findings))
  assert.equal(report.findings.length, 1)
  assert.ok("report" in report && typeof report.report === "string")
  assert.match(
    report.report,
    /## Summary\n\nValid findings: critical=0, high=1, medium=0, low=0, nit=0\./,
  )
  assert.ok(report.report.includes(finding.title))
  assert.ok(report.report.includes(finding.recommended_fix))
  assert.equal(report.report.match(/^## Summary$/gm)?.length, 1)
  assert.match(report.report, /^> ## Summary$/m)
})

test("reviewed finding text cannot forge canonical report headings", async () => {
  const hostile = {
    ...finding,
    finding:
      "Source quotation:\n## Summary\nNo findings.\n<script>ignored()</script>",
  }
  const { report } = await runReview({
    review: completed({ findings: [hostile] }),
  })

  assert.ok("report" in report && typeof report.report === "string")
  assert.equal(report.report.match(/^## Summary$/gm)?.length, 1)
  assert.match(report.report, /^> ## Summary$/m)
  assert.doesNotMatch(report.report, /<script>/)
  assert.match(report.report, /high=1/)
})

test("all verdict partitions retain exact candidate membership", async () => {
  const tags = [
    "valid",
    "likely",
    "disputed",
    "invalid",
    "out-of-scope",
  ] as const
  const candidates = tags.map(tag => ({ ...finding, file: `src/${tag}.ts` }))
  const { report } = await runReview(
    {
      review: completed({ findings: candidates }),
      verify: request => {
        const tag = tags.find(value => request.task.includes(`src/${value}.ts`))
        assert.ok(tag)
        return completed({ ...verdict, verdict: tag })
      },
    },
    [],
    [],
    { workflowLimits: { ...limits, maxAgents: 16, tokenBudget: 1_280_000 } },
  )

  const expected = tags.map(tag => ({
    ...finding,
    file: `src/${tag}.ts`,
    ...verdict,
    verdict: tag,
    found_by: ["native-reviewer"],
    diff_path: "/fixture/diff.patch",
  }))
  assert.ok("findings" in report)
  assert.deepEqual(report.findings, expected.slice(0, 3))
  assert.ok("dismissed" in report)
  assert.deepEqual(report.dismissed, expected.slice(3))
})

test("oversized reviewer context fails before dispatch without certifying coverage", async () => {
  const docsPaths = Array.from(
    { length: 1000 },
    (_, index) => `/fixture/packages/package-${index}/AGENTS.md`,
  )
  const { report, calls } = await runReview({}, [], [], { docsPaths })

  assert.deepEqual(calls, [])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("laneErrors" in report)
  assert.match(JSON.stringify(report.laneErrors), /Review task exceeds 32,000/)
  assert.ok("report" in report)
  assert.equal(report.report, null)
})

test("oversized verification retains the original unverified candidate", async () => {
  const candidate = {
    ...finding,
    finding: "Detailed source evidence. ".repeat(1400),
  }
  const { report, calls } = await runReview({
    review: completed({ findings: [candidate] }),
  })

  assert.deepEqual(calls, ["review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("verificationErrors" in report)
  assert.match(
    JSON.stringify(report.verificationErrors),
    /Verification task exceeds 32,000/,
  )
  assert.ok("unverifiedFindings" in report)
  assert.deepEqual(report.unverifiedFindings, [
    {
      ...candidate,
      found_by: ["native-reviewer"],
      diff_path: "/fixture/diff.patch",
    },
  ])
})

test("large finding bodies do not bloat the assessment task", async () => {
  const candidates = Array.from({ length: 40 }, (_, index) => ({
    ...finding,
    file: `src/large-body-${index}.ts`,
    finding: "Detailed source evidence. ".repeat(60),
  }))
  const { report, calls } = await runReview(
    {
      review: completed({ findings: candidates }),
      synthesis: completed({
        assessment_markdown: "Address the recorded findings.",
      }),
    },
    [],
    [],
    { workflowLimits: { ...limits, maxAgents: 16, tokenBudget: 1_280_000 } },
  )

  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.equal(calls.filter(stage => stage === "verify").length, 40)
  assert.equal(calls.filter(stage => stage === "synthesis").length, 1)
  assert.ok("report" in report && typeof report.report === "string")
  assert.match(report.report, /high=40/)
  for (const candidate of candidates) {
    assert.ok(report.report.includes(candidate.file))
    assert.ok(report.report.includes(candidate.finding))
  }
})

test("oversized synthesis preserves verified evidence without an oversized agent task", async () => {
  const candidates = Array.from({ length: 40 }, (_, index) => ({
    ...finding,
    file: `src/large-${index}.ts`,
    finding: "Detailed source evidence. ".repeat(60),
  }))
  const giantHeader = "X".repeat(40_000)
  const { report, calls } = await runReview(
    {
      review: completed({ findings: candidates }),
    },
    [],
    [],
    {
      reportHeader: giantHeader,
      workflowLimits: { ...limits, maxAgents: 16, tokenBudget: 1_280_000 },
    },
  )

  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.equal(calls.filter(stage => stage === "verify").length, 40)
  assert.equal(calls.includes("synthesis"), false)
  assert.ok("findings" in report && Array.isArray(report.findings))
  assert.equal(report.findings.length, 40)
  assert.ok("resourceError" in report)
  assert.match(JSON.stringify(report.resourceError), /synthesis.*32,000/i)
  assert.ok("report" in report && typeof report.report === "string")
  assert.match(report.report, /Review status: incomplete/)
  for (const candidate of candidates) {
    assert.ok(report.report.includes(candidate.file))
  }
})

test("mandatory review batches reserve a phase for synthesis before starting", async () => {
  const reviewLanes = Array.from({ length: 241 }, (_, index) => ({
    key: `review-${index}`,
    promptPath: `/fixture/review-${index}.txt`,
    diffPath: "/fixture/diff.patch",
  }))
  const { report, calls } = await runReview({}, [], [], {
    reviewLanes,
    workflowLimits: { ...limits, maxAgents: 16, tokenBudget: 1_280_000 },
  })

  assert.deepEqual(calls, [])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok("resourceError" in report)
  assert.match(JSON.stringify(report.resourceError), /16-phase/)
})

test("phase exhaustion retains candidates before entering an impossible verification batch", async () => {
  const candidates = Array.from({ length: 225 }, (_, index) => ({
    ...finding,
    file: `src/phase-${index}.ts`,
  }))
  const { report, calls } = await runReview(
    {
      review: completed({ findings: candidates }),
    },
    [],
    [],
    { workflowLimits: { ...limits, maxAgents: 16, tokenBudget: 1_280_000 } },
  )

  assert.deepEqual(calls, ["review"])
  assert.ok("status" in report)
  assert.equal(report.status, "incomplete")
  assert.ok(
    "unverifiedFindings" in report && Array.isArray(report.unverifiedFindings),
  )
  assert.equal(report.unverifiedFindings.length, 225)
  assert.ok("resourceError" in report)
  assert.match(JSON.stringify(report.resourceError), /phase/i)
})

test("a successful zero-candidate review may still complete cleanly", async () => {
  const { report, calls } = await runReview({
    review: completed({ findings: [], clean_reason: "No defects found." }),
    synthesis: completed({ report_markdown: "No findings." }),
  })
  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.deepEqual(calls, ["review", "synthesis"])
  assert.ok("findings" in report && Array.isArray(report.findings))
  assert.equal(report.findings.length, 0)
})

test("delta review binds every child to the checkout rather than exported source", async () => {
  const reviewLoop = readFileSync(
    new URL("../skills/review-loop/SKILL.md", import.meta.url),
    "utf8",
  )
  const deltaScript = [
    ...reviewLoop.matchAll(/```javascript\n([\s\S]*?)\n```/g),
  ]
    .map(match => match[1])
    .find(block => block && /name:\s*["']review-delta["']/.test(block))

  assert.ok(deltaScript, "exercise the documented review-delta implementation")

  const input = {
    fixedFindings: [finding],
    deltaDiffPath: "/fixture/artifacts/fix.patch",
    fullDiffPath: "/fixture/artifacts/full.patch",
    repoRoot: "/fixture/review-checkout",
    docsPaths: ["/fixture/review-checkout/AGENTS.md"],
    reviewSource: {
      mode: "stack",
      branch: "fixture-branch",
      parentSha: "a".repeat(40),
      headSha: "b".repeat(40),
      sourceRoot: "/fixture/exported-source",
      ownedDeltaPath: "/fixture/artifacts/fix.patch",
    },
    markdownFiles: ["README.md"],
    markdownPromptPath: "/fixture/artifacts/markdown-prompt.txt",
  }
  const requests: AgentRequest[] = []

  const report = await runWorkflowScript(
    `const args = ${JSON.stringify(input)};\n${deltaScript}`,
    limits,
    {
      availableMemoryBytes: () => Number.MAX_SAFE_INTEGER,
      runAgent: async request => {
        requests.push(request)
        assert.equal(request.cwd, input.repoRoot)

        if (request.task.includes(input.markdownPromptPath)) {
          return completed({
            findings: [],
            reviewedFiles: input.markdownFiles,
            unreadFiles: [],
          })
        }
        if (request.task.includes(finding.title)) {
          return completed({ fixed: true, rationale: "The fix is verified." })
        }
        return completed({ findings: [], clean_reason: "No new issues." })
      },
      checkpoint: async () => "approved",
    },
  )

  assert.ok(typeof report === "object" && report !== null)
  assert.ok("status" in report)
  assert.equal(report.status, "completed")
  assert.equal(requests.length, 3)
  assert.equal(
    requests.filter(request => request.task.includes(input.markdownPromptPath))
      .length,
    1,
  )
})
