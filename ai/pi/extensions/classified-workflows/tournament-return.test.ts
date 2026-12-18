import assert from "node:assert/strict"
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  realpathSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { retainTournamentReturns } from "./tournament-return.ts"

test("classified returns survive interruption without overwrites or preview truncation", async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "return-check-")))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, ".tmp", "tournament-run1")
  mkdirSync(directory, { recursive: true })
  const reply = {
    status: "completed",
    output: "x".repeat(3400),
    usageTokens: 8,
  } as const
  let calls = 0
  const runner = retainTournamentReturns(
    "Tournament: generate run1",
    root,
    [directory],
    async () => {
      calls++
      return reply
    },
  )
  const request = { task: "Reference example: compare" }
  const controller = new AbortController()
  const signal = controller.signal
  assert.deepEqual(await runner(request, signal), reply)
  controller.abort()
  const path = join(directory, "return-example.json")
  const saved = JSON.parse(readFileSync(path, "utf8"))
  assert.equal(saved.output, reply.output)
  assert.equal(saved.outputCharacters, 3400)
  const restarted = retainTournamentReturns(
    "Tournament: generate run1",
    root,
    [directory],
    async () => {
      calls++
      return reply
    },
  )
  assert.equal(
    (await restarted(request, new AbortController().signal)).status,
    "blocked",
  )
  assert.equal(calls, 1)
  assert.equal(
    (
      await retainTournamentReturns(
        "Tournament: generate run1",
        root,
        [],
        async () => reply,
      )(request, signal)
    ).status,
    "blocked",
  )
  const link = join(root, ".tmp", "tournament-alias")
  symlinkSync(directory, link)
  assert.equal(
    (
      await retainTournamentReturns(
        "Tournament: judge alias",
        root,
        [link],
        async () => reply,
      )(request, signal)
    ).status,
    "blocked",
  )

  const linkedParent = realpathSync(mkdtempSync(join(tmpdir(), "return-link-")))
  t.after(() => rmSync(linkedParent, { recursive: true, force: true }))
  const linkedRoot = join(linkedParent, "workspace-link")
  symlinkSync(root, linkedRoot)
  const linkedDirectory = join(linkedRoot, ".tmp", "tournament-run2")
  mkdirSync(linkedDirectory, { recursive: true })
  const linkedRunner = retainTournamentReturns(
    "Tournament: generate run2",
    linkedRoot,
    [linkedDirectory],
    async () => reply,
  )
  assert.deepEqual(
    await linkedRunner(request, new AbortController().signal),
    reply,
  )
})
