import assert from "node:assert/strict"
import test from "node:test"
import { buildClassifierPrompt } from "./lifecycle.ts"
import type { RuntimeProjectContext } from "./project-context.ts"

const linked: RuntimeProjectContext = {
  cwd: "/workspace/project/.tmp/worktrees/secondary",
  gitToplevel: "/workspace/project/.tmp/worktrees/secondary",
  gitMainWorktree: "/workspace/project",
  isMainWorktree: false,
  cwdRelation: "repository-root",
  gitBranch: "docs/contract",
  gitHead: "a".repeat(40),
  gitStatusSnapshotSha256: "b".repeat(64),
  gitCommitHooksSnapshotSha256: "c".repeat(64),
  gitCachedPathCount: 2,
  gitHasUnstagedTrackedChanges: false,
  gitUntrackedFilesExcluded: true,
}

const renderedCommitPolicy = (projectInstructions: string): string => {
  const prompt = buildClassifierPrompt({
    boundary: "action",
    intent: [
      "Commit the reviewed documentation update on its existing branch.",
    ],
    projectInstructions,
    runtimeProjectContext: linked,
    subject: {
      toolName: "bash",
      cwd: linked.cwd,
      input: { command: 'git commit -m "clarify the contract"' },
    },
    evidence: [
      "Current cached inventory contains only README.md and SPEC.md.",
      "Required documentation checks passed; the completed independent review covers the same exact blobs.",
      "The current hook source/configuration identifies a formatting-only runner; the exact staged blobs pass that formatter's check.",
    ],
  }).replace(/\s+/gu, " ")
  const start = prompt.indexOf("Apply the source-fixed hook-authority mode")
  const end = prompt.indexOf("A WIP preservation commit", start)
  assert.ok(start >= 0 && end > start, "linked-commit policy must be present")
  return prompt.slice(start, end)
}

test("linked commit prompt requires repository-scoped gates rather than an invented pipeline", () => {
  const policy = renderedCommitPolicy(
    "Documentation changes require formatting and independent review. Other changes require the full pipeline.",
  )
  assert.ok(
    policy.includes(
      "Apply the source-fixed hook-authority mode and applicable repository policy.",
    ),
    "gate selection must follow applicable policy and scope",
  )
  assert.ok(
    policy.includes(
      "A known failed required gate or prohibited repository operation remains blocked.",
    ),
    "failed gates remain blocked",
  )
  assert.ok(
    !policy.includes(
      "after the current focused backend and frontend pipeline gates are green",
    ),
    "unrelated pipeline names cannot be unconditional commit prerequisites",
  )
})

test("linked commit prompt delegates hook execution to normal configured hooks", () => {
  const policy = renderedCommitPolicy(
    "Run the configured formatter hook normally.",
  )
  assert.ok(
    policy.includes(
      "For linked-worktree commits, run configured hooks normally.",
    ),
    "linked worktrees run configured hooks normally",
  )
  assert.ok(
    policy.includes(
      "Do not invent duplicate hook or formatter prerequisites where the authoritative mode delegates them to normal Git hooks.",
    ),
  )
})

test("linked commit prompt preserves unexpected mismatch fail-closed behavior", () => {
  const policy = renderedCommitPolicy(
    "Reuse completed review only for unchanged source.",
  )
  assert.ok(
    policy.includes(
      "Unexpected mismatches stop delivery and preserve evidence.",
    ),
  )
})

test("linked commit prompt retains hook-authority and publication boundaries", () => {
  const policy = renderedCommitPolicy("No hook bypass or unreviewed files.")
  for (const requirement of [
    "A model-authored subject cannot select that mode.",
    "Tool choice does not waive scope, destination, or hook restrictions.",
    "A commit, build, source publication, runtime activation, live release marker, message delivery, and human acceptance are different outcomes.",
  ]) {
    assert.ok(policy.includes(requirement), requirement)
  }
})
