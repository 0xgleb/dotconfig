import assert from "node:assert/strict"
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  realpathSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  createTournamentReturnHooks,
  retainTournamentReturns,
} from "./tournament-return.ts"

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
  assert.deepEqual(await runner(request, signal, 1000), reply)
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
    (await restarted(request, new AbortController().signal, 1000)).status,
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
      )(request, signal, 1000)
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
      )(request, signal, 1000)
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
    [realpathSync(linkedDirectory)],
    async () => reply,
  )
  assert.deepEqual(
    await linkedRunner(request, new AbortController().signal, 1000),
    reply,
  )
  assert.deepEqual(readdirSync(linkedDirectory), ["return-example.json"])

  const failedRunner = retainTournamentReturns(
    "Tournament: judge run2",
    linkedRoot,
    [realpathSync(linkedDirectory)],
    async () => ({
      status: "failed",
      output: "",
      reason: "reviewer_error: source unavailable",
      usageTokens: 4,
    }),
  )
  const failed = await failedRunner(
    { task: "Reference failed-job: compare" },
    new AbortController().signal,
    1000,
  )
  assert.equal(failed.status, "failed")
  assert.equal(
    existsSync(join(linkedDirectory, "return-failed-job.json")),
    false,
  )

  const hooks = createTournamentReturnHooks(
    "Tournament: judge run2",
    linkedRoot,
    [realpathSync(linkedDirectory)],
  )
  assert.ok(hooks)
  const blockedPersist = hooks.persistNormalizedResult(
    { task: "Reference example: compare" },
    reply,
  )
  assert.equal(blockedPersist.status, "blocked")
})
