import assert from "node:assert/strict"
import test from "node:test"
import * as projection from "./projection.ts"

const { includedInstructions } = projection

test("addenda retain individual attribution only when the joined bytes match", () => {
  const sources = [
    { path: "/fixture/first.md", content: "FIRST" },
    { path: "/fixture/second.md", content: "SECOND" },
  ]
  assert.ok("includedAddenda" in projection)
  const { includedAddenda } = projection
  assert.ok(typeof includedAddenda === "function")
  assert.deepEqual(includedAddenda(sources, "FIRST\n\nSECOND"), sources)
  assert.deepEqual(includedAddenda(sources, "PREFIX FIRST\n\nSECOND"), [])
  assert.deepEqual(includedAddenda(sources, undefined), [])
  const assembled = "CLI_LITERAL\n\nFIRST\n\nSECOND"
  assert.deepEqual(includedAddenda(sources, assembled, assembled), sources)
  assert.deepEqual(includedAddenda(sources, "FIRST\n\nSECOND", assembled), [])
})

test("only explicitly admitted source bytes retained in the final request are inspectable", () => {
  const local = { path: "/fixture/AGENTS.md", content: "LOCAL_CANARY" }
  const removed = { path: "/removed/AGENTS.md", content: "REMOVED_CANARY" }
  const other = { path: "/other/AGENTS.md", content: "PROTECTED_CANARY" }
  const request = {
    project_context: `Project-specific instructions and guidelines:\n\n<project_instructions path="${local.path}">\n${local.content}\n</project_instructions>\n\n<project_instructions path="${other.path}">\n${other.content}\n</project_instructions>`,
    preamble: other.content,
  }
  assert.deepEqual(
    includedInstructions(
      [local, other],
      new Set([local.path, removed.path]),
      request.project_context,
    ),
    [local],
  )
  assert.deepEqual(
    includedInstructions(
      [local],
      new Set([local.path]),
      `<project_instructions path="/fixture/other.md">\n${request.project_context}\n</project_instructions>`,
    ),
    [],
  )
  assert.deepEqual(
    includedInstructions(
      [local, removed, other],
      new Set([local.path]),
      request.project_context,
    ),
    [],
  )
  assert.deepEqual(
    includedInstructions([local, other], new Set(), request.project_context),
    [],
  )
})
