import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs"
import { join } from "node:path"
import test from "node:test"
import { Effect, Either, Option, Schema } from "effect"
import { openBeadsTaskStore } from "./beads-store.ts"
import { importBeadsPlan } from "./beads-import.ts"
import { decodeIssueReference } from "./identity.ts"
import { TaskIdSchema, type IssueTaskDetail } from "./model.ts"
import type { WorkspaceContext } from "./workspace.ts"

const ref = decodeIssueReference({ repository: "owner/project", number: 12 })
assert.ok(Either.isRight(ref))
const issue = ref.right
const id = () => Schema.decodeSync(TaskIdSchema)(randomUUID())
const first = id()
const steps: readonly IssueTaskDetail[] = [
  {
    issue,
    revision: 4,
    task: { id: first, text: "Verify import", status: "done" },
    dependsOn: [],
  },
  {
    issue,
    revision: 4,
    task: { id: id(), text: "Inspect\nremaining steps", status: "doing" },
    dependsOn: [{ issue, id: first }],
  },
]

const context = (workspaceRoot: string): WorkspaceContext => ({
  workspaceRoot,
  manifestPath: join(workspaceRoot, "workspace.toml"),
  owner: "owner",
  repo: issue.repository,
  backlog: { human: "github", agent: "beads" },
})

test("invalid or cross-workspace imports fail before reaching bd", async () => {
  const workspace = context(process.cwd())
  const result = await Effect.runPromise(
    Effect.either(importBeadsPlan(workspace, [...steps, ...steps])),
  )
  assert.ok(Either.isLeft(result))
  assert.equal(result.left.code, "invalid_plan")
  const mismatch = await Effect.runPromise(
    Effect.either(
      importBeadsPlan(
        { ...workspace, backlog: { human: "github", agent: "backlog-md" } },
        steps,
      ),
    ),
  )
  assert.ok(Either.isLeft(mismatch))
  assert.equal(mismatch.left.code, "workspace")
})

const installed = spawnSync("bd", ["--version"]).status === 0

test(
  "Beads reopens imported statuses and blockers without duplicating or overwriting steps",
  { skip: !installed },
  async () => {
    const parent = join(process.cwd(), ".tmp/beads-plan-check")
    mkdirSync(parent, { recursive: true })
    const cwd = realpathSync(mkdtempSync(join(parent, "import-")))
    try {
      const init = spawnSync(
        "bd",
        [
          "init",
          "--non-interactive",
          "--skip-hooks",
          "--skip-agents",
          "--prefix",
          "plan",
        ],
        { cwd, encoding: "utf8" },
      )
      assert.equal(init.status, 0, init.stderr)
      const workspace = context(cwd)
      for (let n = 0; n < 2; n++)
        assert.deepEqual(
          await Effect.runPromise(importBeadsPlan(workspace, steps)),
          steps,
        )
      const store = await Effect.runPromise(openBeadsTaskStore(workspace))
      for (const step of steps)
        assert.deepEqual(
          await Effect.runPromise(store.readTask(issue, step.task.id)),
          Option.some(step),
        )
      const progress = await Effect.runPromise(store.readProgress(issue))
      assert.ok(Option.isSome(progress))
      assert.equal(progress.value.currentTask?.status, "doing")
      assert.equal(progress.value.counts.done, 1)
      const pages = await Effect.runPromise(
        store.readManyTasks([
          { issue, page: { limit: 1 } },
          { issue, page: { limit: 2 }, filter: { status: "done" } },
        ]),
      )
      const cursor = pages[0]?.page?.next
      assert.ok(cursor)
      assert.deepEqual(pages[1]?.page?.tasks, [steps[0]?.task])
      const tail = await Effect.runPromise(
        store.readTasks(issue, { limit: 1, after: cursor }, undefined),
      )
      assert.ok(Option.isSome(tail))
      assert.equal(tail.value.next, null)
      assert.notEqual(tail.value.tasks[0]?.id, cursor)
      const foreign = decodeIssueReference({
        repository: "owner/foreign",
        number: 12,
      })
      assert.ok(Either.isRight(foreign))
      assert.ok(
        Either.isLeft(
          await Effect.runPromise(
            Effect.either(store.readProgress(foreign.right)),
          ),
        ),
      )
      const list = spawnSync("bd", ["list", "--all", "--json"], {
        cwd,
        encoding: "utf8",
      })
      assert.equal(JSON.parse(list.stdout).length, 2)
      const changed = steps.map(row => ({
        ...row,
        task: { ...row.task, text: "different" },
      }))
      const result = await Effect.runPromise(
        Effect.either(importBeadsPlan(workspace, changed)),
      )
      assert.ok(Either.isLeft(result))
      assert.equal(result.left.code, "conflict")
    } finally {
      rmSync(cwd, { recursive: true })
    }
  },
)
