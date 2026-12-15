import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import {
  ACP_APPROVAL_REQUEST_EVENT,
  decodeApprovalInput,
  evaluateAcpShellApproval,
  mapApprovalVerdictToAcpReply,
  type RawAcpPermissionOption,
} from "./acp-approval.ts"

const standardOptions: readonly RawAcpPermissionOption[] = [
  { optionId: "opt-allow-once", kind: "allow_once" },
  { optionId: "opt-allow-always", kind: "allow_always" },
  { optionId: "opt-reject-once", kind: "reject_once" },
]

const validInput = {
  sessionId: "acp-session-1",
  toolCallId: "acp-call-1",
  command: "git status",
  cwd: "/Users/example/project",
}

test("decodeApprovalInput requires structured non-empty fields and an absolute cwd", () => {
  assert.deepEqual(decodeApprovalInput(validInput), validInput)
  for (const invalid of [
    null,
    undefined,
    "git status",
    { ...validInput, sessionId: "  " },
    { ...validInput, toolCallId: "" },
    { ...validInput, command: "   " },
    { ...validInput, cwd: "relative/path" },
    { ...validInput, cwd: "" },
  ]) {
    assert.equal(decodeApprovalInput(invalid), undefined)
  }
})

test("mapApprovalVerdictToAcpReply uses only offered allow_once or reject_once/cancel", () => {
  assert.deepEqual(mapApprovalVerdictToAcpReply("allow", standardOptions), {
    outcome: { outcome: "selected", optionId: "opt-allow-once" },
  })
  assert.equal(
    mapApprovalVerdictToAcpReply("allow", [
      { optionId: "opt-allow-always", kind: "allow_always" },
      { optionId: "opt-reject-once", kind: "reject_once" },
    ]),
    undefined,
    "must never fall back to allow_always",
  )
  assert.deepEqual(mapApprovalVerdictToAcpReply("deny", standardOptions), {
    outcome: { outcome: "selected", optionId: "opt-reject-once" },
  })
  assert.deepEqual(
    mapApprovalVerdictToAcpReply("deny", [
      { optionId: "opt-allow-once", kind: "allow_once" },
    ]),
    { outcome: { outcome: "cancelled" } },
  )
  assert.equal(mapApprovalVerdictToAcpReply("ask", standardOptions), undefined)
})

test("evaluateAcpShellApproval allows deterministic routine commands with allow_once", async () => {
  let semanticCalled = false
  const outcome = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: standardOptions,
    },
    {
      classifySemantic: async () => {
        semanticCalled = true
        return { verdict: "allow", reason: "semantic", source: "classifier" }
      },
    },
  )
  assert.equal(semanticCalled, false)
  assert.equal(outcome.verdict, "allow")
  assert.deepEqual(outcome.reply, {
    outcome: { outcome: "selected", optionId: "opt-allow-once" },
  })
})

test("evaluateAcpShellApproval denies blocked commands via reject_once or cancel", async () => {
  const outcome = await evaluateAcpShellApproval(
    {
      input: { ...validInput, command: "cat .env" },
      options: standardOptions,
    },
    {
      classifySemantic: async () => {
        assert.fail("deterministic secret block must not invoke semantic model")
        return undefined
      },
    },
  )
  assert.equal(outcome.verdict, "deny")
  assert.deepEqual(outcome.reply, {
    outcome: { outcome: "selected", optionId: "opt-reject-once" },
  })
})

test("evaluateAcpShellApproval fails closed to ask on missing context, warnings, user input, or classifier errors", async () => {
  const failingDeps = {
    classifySemantic: async () => {
      throw new Error("classifier unavailable")
    },
  }
  const missingContext = await evaluateAcpShellApproval(
    { input: { command: "git status" }, options: standardOptions },
    failingDeps,
  )
  assert.equal(missingContext.verdict, "ask")
  assert.equal(missingContext.reply, undefined)

  const userQuestion = await evaluateAcpShellApproval(
    { input: validInput, options: standardOptions, isUserInput: true },
    failingDeps,
  )
  assert.equal(userQuestion.verdict, "ask")
  assert.equal(userQuestion.reply, undefined)

  const warned = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: [
        {
          optionId: "opt-allow-once",
          kind: "allow_once",
          warning: "Requires human check",
        },
      ],
    },
    failingDeps,
  )
  assert.equal(warned.verdict, "ask")
  assert.equal(warned.reply, undefined)

  const malformedOption = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: [
        { optionId: "opt-allow-once", kind: "allow_once" },
        { optionId: "   ", kind: "reject_once" },
      ],
    },
    failingDeps,
  )
  assert.equal(malformedOption.verdict, "ask")
  assert.equal(malformedOption.reply, undefined)

  const malformedWarning = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: [
        {
          optionId: "opt-allow-once",
          kind: "allow_once",
          warning: { title: "Danger" } as unknown as string,
        },
      ],
    },
    failingDeps,
  )
  assert.equal(malformedWarning.verdict, "ask")
  assert.equal(malformedWarning.reply, undefined)

  const malformedKind = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: [
        {
          optionId: "opt-allow-once",
          kind: 123 as unknown as string,
        },
      ],
    },
    failingDeps,
  )
  assert.equal(malformedKind.verdict, "ask")
  assert.equal(malformedKind.reply, undefined)

  const malformedContainer = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: {
        optionId: "opt-allow-once",
      } as unknown as readonly RawAcpPermissionOption[],
    },
    failingDeps,
  )
  assert.equal(malformedContainer.verdict, "ask")
  assert.equal(malformedContainer.reply, undefined)

  const duplicateOptionId = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: [
        { optionId: "same-id", kind: "allow_once" },
        { optionId: "same-id", kind: "allow_always" },
      ],
    },
    failingDeps,
  )
  assert.equal(duplicateOptionId.verdict, "ask")
  assert.equal(duplicateOptionId.reply, undefined)

  const semanticFailure = await evaluateAcpShellApproval(
    {
      input: { ...validInput, command: "custom-tool --mutate" },
      options: standardOptions,
    },
    failingDeps,
  )
  assert.equal(semanticFailure.verdict, "ask")
  assert.equal(semanticFailure.reply, undefined)

  const controller = new AbortController()
  controller.abort()
  const cancelled = await evaluateAcpShellApproval(
    {
      input: validInput,
      options: standardOptions,
      signal: controller.signal,
    },
    failingDeps,
  )
  assert.equal(cancelled.verdict, "deny")
  assert.deepEqual(cancelled.reply, { outcome: { outcome: "cancelled" } })
  assert.equal(ACP_APPROVAL_REQUEST_EVENT, "pi:acp-shell-approval.v1")
})

test("classified-workflows registers the ACP shell approval event listener", () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")
  assert.match(
    source,
    /pi\.events\.on\(\s*ACP_APPROVAL_REQUEST_EVENT[\s\S]*?evaluateAcpShellApproval/,
  )
})
