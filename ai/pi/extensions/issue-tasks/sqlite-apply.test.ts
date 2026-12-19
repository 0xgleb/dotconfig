import assert from "node:assert/strict"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  readFileSync,
  rmSync,
} from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { Cause, Deferred, Effect, Either, Exit, Fiber, Option } from "effect"
import { makeSqliteRegistryStore } from "../agent-registry/sqlite-store.ts"
import { decodeIssueReference } from "./identity.ts"
import {
  openSqliteTaskStore,
  type SqliteTaskStore,
  type TaskApplyContext,
} from "./sqlite-store.ts"
import { MAX_TRANSITION_TEXT } from "./transition.ts"
import type { MutationBatchId, TaskFilter } from "./model.ts"

const run = Effect.runPromise

const parent = fileURLToPath(
  new URL("../../../../.tmp/issue-plans-tests/", import.meta.url),
)

const a = { repository: "0xgleb/dotconfig", number: 1 }
const b = { repository: "dataclique/yielduck", number: 1 }

const issue = (raw = a) => {
  const value = decodeIssueReference(raw)
  assert.ok(Either.isRight(value))
  return value.right
}

const context = (
  requestId: string,
  cancellation: TaskApplyContext["cancellation"] = "forbidden",
): TaskApplyContext => ({
  actorId: "fixture-worker",
  requestId,
  now: 1_000,
  cancellation,
})

const added = (key: string, target = a) => ({
  issue: target,
  task: { kind: "added", key },
})

const existing = (id: string, target = a) => ({
  issue: target,
  task: { kind: "existing", id },
})

const batch = (operations: readonly unknown[], issues = [a, b]) => ({
  issues,
  operations,
})

const fixture = async (work: (path: string, root: string) => Promise<void>) => {
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  const root = mkdtempSync(join(parent, "apply-"))

  try {
    await work(join(root, "registry.sqlite"), root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

const withStore = async <A>(
  path: string,
  work: (store: SqliteTaskStore) => Promise<A>,
): Promise<A> => {
  const store = await run(
    openSqliteTaskStore({ databasePath: path, busyTimeoutMs: 0 }),
  )

  try {
    return await work(store)
  } finally {
    await run(store.close())
  }
}

const sql = <A>(path: string, work: (database: DatabaseSync) => A): A => {
  const database = new DatabaseSync(path)

  try {
    return work(database)
  } finally {
    database.close()
  }
}

const auditDependencyWrites = (path: string) =>
  sql(path, database =>
    database.exec(`
    CREATE TABLE fixture_edge_writes (
      operation TEXT, task_id TEXT, depends_on_id TEXT
    ) STRICT;
    CREATE TRIGGER fixture_edge_insert AFTER INSERT ON issue_plan_dependencies
    BEGIN
      INSERT INTO fixture_edge_writes VALUES ('insert', NEW.task_id, NEW.depends_on_id);
    END;
    CREATE TRIGGER fixture_edge_delete AFTER DELETE ON issue_plan_dependencies
    BEGIN
      INSERT INTO fixture_edge_writes VALUES ('delete', OLD.task_id, OLD.depends_on_id);
    END;
  `),
  )

const dependencyWrites = (path: string) =>
  sql(path, database =>
    database
      .prepare(
        "SELECT operation, task_id, depends_on_id FROM fixture_edge_writes ORDER BY rowid",
      )
      .all()
      .map(row => [row.operation, row.task_id, row.depends_on_id]),
  )

interface ObservedRead {
  readonly query: string
  readonly method: "get" | "all"
  readonly result: unknown
}

const observeReads = async <A>(
  accepts: (query: string) => boolean,
  work: () => Promise<A>,
): Promise<{ readonly value: A; readonly reads: readonly ObservedRead[] }> => {
  const reads: ObservedRead[] = []

  const prepare = DatabaseSync.prototype.prepare
  DatabaseSync.prototype.prepare = function (query) {
    const statement = prepare.call(this, query)

    if (accepts(query))
      for (const method of ["get", "all"] as const) {
        const read = statement[method]

        Object.defineProperty(statement, method, {
          value: (...parameters: readonly unknown[]) => {
            const result: unknown = Reflect.apply(read, statement, parameters)
            reads.push({ query, method, result })
            return result
          },
        })
      }

    return statement
  }

  try {
    return { value: await work(), reads }
  } finally {
    DatabaseSync.prototype.prepare = prepare
  }
}

const materializedStrings = (
  reads: readonly ObservedRead[],
  field?: string,
): readonly string[] => {
  const entries: readonly (readonly [string, unknown])[] = reads.flatMap(
    read => {
      const rows: readonly unknown[] = Array.isArray(read.result)
        ? read.result
        : [read.result]

      return rows.flatMap(row => {
        if (typeof row !== "object" || row === null) return []

        return Object.entries(row).filter(
          ([name]) => field === undefined || name === field,
        )
      })
    },
  )
  assert.ok(
    entries.length > 0,
    `No production projection for ${field} was observed`,
  )

  return entries.flatMap(([, value]) =>
    typeof value === "string" ? [value] : [],
  )
}

const receiptJson = (path: string, id: MutationBatchId): string =>
  sql(path, database => {
    const row = database
      .prepare("SELECT result_json FROM issue_plan_batches WHERE id = ?")
      .get(id)
    assert.ok(row && typeof row.result_json === "string")
    return row.result_json
  })

const writeReceiptJson = (path: string, id: MutationBatchId, json: string) =>
  sql(path, database =>
    database
      .prepare("UPDATE issue_plan_batches SET result_json = ? WHERE id = ?")
      .run(json, id),
  )

const historyJson = (path: string, id: MutationBatchId, index = 0): string =>
  sql(path, database => {
    const row = database
      .prepare(
        "SELECT payload_json FROM issue_plan_history WHERE batch_id = ? AND operation_index = ?",
      )
      .get(id, index)
    assert.ok(row && typeof row.payload_json === "string")
    return row.payload_json
  })

const writeHistoryJson = (
  path: string,
  id: MutationBatchId,
  json: string,
  index = 0,
) =>
  sql(path, database =>
    database
      .prepare(
        "UPDATE issue_plan_history SET payload_json = ? WHERE batch_id = ? AND operation_index = ?",
      )
      .run(json, id, index),
  )

const forgeReceiptFields = (
  path: string,
  id: MutationBatchId,
  fields: readonly string[],
  index = 0,
) => {
  const original = receiptJson(path, id)
  const receipt: unknown = JSON.parse(original)

  assert.ok(
    typeof receipt === "object" && receipt !== null && "changed" in receipt,
  )
  assert.ok(Array.isArray(receipt.changed))

  const changed: unknown = receipt.changed[index]

  assert.ok(
    typeof changed === "object" && changed !== null && "fields" in changed,
  )

  changed.fields = fields

  const tampered = JSON.stringify(receipt)
  writeReceiptJson(path, id, tampered)

  return { original, tampered }
}

// Keep the published c2cb44c1 v2 declaration independent of current history DDL.
const restoreVersionTwoHistory = (path: string) =>
  sql(path, database =>
    database.exec(`
    BEGIN IMMEDIATE;
    DROP INDEX IF EXISTS issue_plan_issues_nocase;
    ALTER TABLE issue_plan_history RENAME TO fixture_previous_history;
    CREATE TABLE issue_plan_history (
      sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
      batch_id TEXT NOT NULL REFERENCES issue_plan_batches(id),
      plan_id TEXT NOT NULL REFERENCES issue_plans(id),
      task_id TEXT NOT NULL REFERENCES issue_plan_tasks(id),
      operation_index INTEGER NOT NULL CHECK (operation_index BETWEEN 0 AND 999),
      kind TEXT NOT NULL CHECK (kind IN ('add', 'edit', 'status', 'block')),
      recorded_at INTEGER NOT NULL CHECK (recorded_at BETWEEN 0 AND 9007199254740991),
      payload_json TEXT NOT NULL,
      UNIQUE (batch_id, operation_index)
    ) STRICT;
    INSERT INTO issue_plan_history SELECT * FROM fixture_previous_history;
    DROP TABLE fixture_previous_history;
    CREATE INDEX issue_plan_history_by_task ON issue_plan_history (task_id, sequence);
    UPDATE issue_plan_schema SET version = 2;
    COMMIT;
  `),
  )

const errorCode = async <T, E extends { readonly code: string }>(
  effect: Effect.Effect<T, E>,
  expected: string,
) => {
  const value = await run(Effect.either(effect))
  assert.ok(Either.isLeft(value))
  assert.equal(value.left.code, expected)
}

for (const change of ["text", "status", "block", "transfer"] as const) {
  test(`selective dependency writes omit unchanged edges for ${change}`, async () =>
    fixture(async path => {
      const identity = await withStore(path, async store => {
        const seed = await run(
          store.apply(
            batch([
              { op: "add", issue: a, key: "dependency", text: "Dependency" },
              {
                op: "add",
                issue: a,
                key: "work",
                text: "Work",
                dependsOn: [added("dependency")],
              },
            ]),
            context("selective-seed"),
          ),
        )
        const dependency = seed.created[0]
        const work = seed.created[1]
        assert.ok(dependency && work)
        auditDependencyWrites(path)

        const target = existing(work.id)
        const operation =
          change === "text"
            ? { op: "edit", target, text: "Changed" }
            : change === "status"
              ? { op: "status", target, status: "doing" }
              : change === "block"
                ? {
                    op: "status",
                    target,
                    status: { _tag: "blocked", reason: "Waiting" },
                  }
                : { op: "transfer", target, toIssue: b }
        await run(
          store.apply(batch([operation]), context(`selective-${change}`)),
        )

        assert.deepEqual(dependencyWrites(path), [])
        return { id: work.id, dependency: dependency.id }
      })
      await withStore(path, async reopened => {
        const saved = await run(
          reopened.readTask(issue(change === "transfer" ? b : a), identity.id),
        )
        assert.ok(Option.isSome(saved))
        assert.deepEqual(saved.value.dependsOn, [
          { issue: issue(), id: identity.dependency },
        ])
      })
    }))
}

test("selective dependency writes insert creation edges after all task rows", async () =>
  fixture(async path => {
    const identity = await withStore(path, async store => {
      auditDependencyWrites(path)
      const saved = await run(
        store.apply(
          batch([
            { op: "add", issue: a, key: "work", text: "Work" },
            { op: "add", issue: a, key: "dependency", text: "Dependency" },
            {
              op: "edit",
              target: added("work"),
              dependsOn: [added("dependency")],
            },
          ]),
          context("selective-add"),
        ),
      )
      const work = saved.created[0]
      const dependency = saved.created[1]
      assert.ok(dependency && work)
      assert.deepEqual(dependencyWrites(path), [
        ["insert", work.id, dependency.id],
      ])
      return { id: work.id, dependency: dependency.id }
    })
    await withStore(path, async reopened => {
      const saved = await run(reopened.readTask(issue(), identity.id))
      assert.ok(Option.isSome(saved))
      assert.deepEqual(saved.value.dependsOn, [
        { issue: issue(), id: identity.dependency },
      ])
    })
  }))

for (const mode of ["replace", "clear", "net-revert"] as const) {
  test(`selective dependency writes preserve ${mode} events and reopened edges`, async () =>
    fixture(async path => {
      const identity = await withStore(path, async store => {
        const seeded = await run(
          store.apply(
            batch([
              { op: "add", issue: a, key: "first", text: "First dependency" },
              { op: "add", issue: a, key: "second", text: "Second dependency" },
              {
                op: "add",
                issue: a,
                key: "work",
                text: "Work",
                dependsOn: [added("first")],
              },
            ]),
            context("selective-change-seed"),
          ),
        )
        const first = seeded.created[0]
        const second = seeded.created[1]
        const work = seeded.created[2]
        assert.ok(first && second && work)
        auditDependencyWrites(path)

        const firstEdit = {
          op: "edit",
          target: existing(work.id),
          dependsOn: mode === "clear" ? [] : [existing(second.id)],
        }
        const operations =
          mode === "net-revert"
            ? [
                firstEdit,
                {
                  op: "edit",
                  target: existing(work.id),
                  dependsOn: [existing(first.id)],
                },
              ]
            : [firstEdit]
        const saved = await run(
          store.apply(batch(operations), context(`selective-${mode}`)),
        )
        const dependency = mode === "replace" ? second.id : first.id

        assert.deepEqual(dependencyWrites(path), [
          ["delete", work.id, first.id],
          ...(mode === "clear" ? [] : [["insert", work.id, dependency]]),
        ])
        assert.equal(saved.eventCount, mode === "net-revert" ? 2 : 1)
        return { id: work.id, dependency }
      })
      await withStore(path, async reopened => {
        const saved = await run(reopened.readTask(issue(), identity.id))
        assert.ok(Option.isSome(saved))
        assert.deepEqual(
          saved.value.dependsOn,
          mode === "clear" ? [] : [{ issue: issue(), id: identity.dependency }],
        )
      })
    }))
}

test("selective dependency verification rolls back corruption of an unchanged edge", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const seed = await run(
        store.apply(
          batch([
            { op: "add", issue: a, key: "dependency", text: "Dependency" },
            {
              op: "add",
              issue: a,
              key: "work",
              text: "Work",
              dependsOn: [added("dependency")],
            },
          ]),
          context("selective-corruption-seed"),
        ),
      )
      const work = seed.created[1]
      assert.ok(work)
      sql(path, database =>
        database.exec(`
        CREATE TRIGGER fixture_corrupt_skipped_dependency
        AFTER UPDATE OF text ON issue_plan_tasks
        WHEN NEW.id = '${work.id}'
        BEGIN
          DELETE FROM issue_plan_dependencies WHERE task_id = NEW.id;
        END;
      `),
      )
      const tables = [
        "issue_plans",
        "issue_plan_tasks",
        "issue_plan_dependencies",
        "issue_plan_batches",
        "issue_plan_history",
      ]
      const before = sql(path, database =>
        JSON.stringify(
          tables.map(table =>
            database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
          ),
        ),
      )

      await errorCode(
        store.apply(
          batch([{ op: "edit", target: existing(work.id), text: "Changed" }]),
          context("selective-corruption"),
        ),
        "corrupt_state",
      )

      assert.equal(
        sql(path, database =>
          JSON.stringify(
            tables.map(table =>
              database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
            ),
          ),
        ),
        before,
      )
    })
  }))

test("selective task writes prepare repeated write statements once per batch", async t =>
  fixture(async path => {
    await withStore(path, async store => {
      const seed = await run(
        store.apply(
          batch([
            { op: "add", issue: a, key: "first", text: "First" },
            { op: "add", issue: b, key: "second", text: "Second" },
            { op: "add", issue: b, key: "third", text: "Third" },
          ]),
          context("selective-prepare-seed"),
        ),
      )
      const counts = new Map<string, number>()
      const prefixes = [
        "UPDATE issue_plans SET revision",
        "UPDATE issue_plan_tasks SET plan_id",
        "INSERT INTO issue_plan_history",
      ]
      const prepare = DatabaseSync.prototype.prepare
      t.mock.method(
        DatabaseSync.prototype,
        "prepare",
        function (this: DatabaseSync, query: string) {
          if (prefixes.some(prefix => query.startsWith(prefix)))
            counts.set(query, (counts.get(query) ?? 0) + 1)
          return prepare.call(this, query)
        },
      )

      await run(
        store.apply(
          batch(
            seed.created.map((task, index) => ({
              op: "edit",
              target: existing(task.id, task.issue),
              text: `Changed ${index}`,
            })),
          ),
          context("selective-prepare"),
        ),
      )

      assert.equal(counts.size, 3)
      for (const [query, count] of counts) assert.equal(count, 1, query)
    })
  }))

test("issue-addressed task writes and reads expose issue revisions without an independent container", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const saved = await run(
        store.apply(
          batch(
            [{ op: "add", issue: a, key: "only", text: "Issue requirement" }],
            [a],
          ),
          context("issue-only-contract"),
        ),
      )
      const created = saved.created[0]

      assert.ok(created)
      assert.deepEqual(saved, {
        kind: "saved",
        receipt: "committed",
        batchId: saved.batchId,
        issues: [{ issue: a, revision: 1 }],
        changed: [
          {
            issue: a,
            id: created.id,
            revision: 1,
            fields: ["text", "status", "dependsOn"],
          },
        ],
        created: [{ issue: a, key: "only", id: created.id }],
        eventCount: 1,
      })

      const page = await run(store.readTasks(issue(), { limit: 10 }))

      assert.ok(Option.isSome(page))
      assert.deepEqual(page.value, {
        issue: a,
        revision: 1,
        tasks: [
          {
            id: created.id,
            text: "Issue requirement",
            status: "todo",
          },
        ],
        next: null,
      })
    })
  }))

for (const change of ["add", "edit", "block"]) {
  test(`final task text budget admits the boundary and rejects overflowing ${change}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const largeText = "x".repeat(131_072)
        assert.equal(largeText.length * 64, MAX_TRANSITION_TEXT)

        const ids: string[] = []
        for (let index = 0; index < 64; index++) {
          const seeded = await run(
            store.apply(
              batch(
                [
                  {
                    op: "add",
                    issue: a,
                    key: "seed",
                    text: index === 63 ? largeText.slice(2) : largeText,
                  },
                ],
                [a],
              ),
              context(`text-seed-${index}`),
            ),
          )
          const created = seeded.created[0]
          assert.ok(created)
          ids.push(created.id)
        }

        const small = await run(
          store.apply(
            batch([{ op: "add", issue: a, key: "small", text: "x" }], [a]),
            context("text-small"),
          ),
        )
        const target = small.created[0]
        assert.ok(target)
        ids.push(target.id)

        const noOps = (targets: readonly string[]) =>
          targets.map(id => ({
            op: "status",
            target: existing(id),
            status: "todo",
          }))

        const boundaryOperation =
          change === "add"
            ? { op: "add", issue: a, key: "boundary", text: "x" }
            : change === "edit"
              ? { op: "edit", target: existing(target.id), text: "xx" }
              : {
                  op: "status",
                  target: existing(target.id),
                  status: { _tag: "blocked", reason: "x" },
                }

        const boundary = await run(
          store.apply(
            batch([...noOps(ids), boundaryOperation], [a]),
            context("text-boundary"),
          ),
        )
        const loadedIds = [
          ...ids,
          ...boundary.created.map(created => created.id),
        ]

        const overflowOperation =
          change === "add"
            ? { op: "add", issue: a, key: "overflow", text: "x" }
            : change === "edit"
              ? { op: "edit", target: existing(target.id), text: "xxx" }
              : {
                  op: "status",
                  target: existing(target.id),
                  status: { _tag: "blocked", reason: "xx" },
                }
        await errorCode(
          store.apply(
            batch([...noOps(loadedIds), overflowOperation], [a]),
            context("text-overflow"),
          ),
          "capacity",
        )

        const after = await run(store.readTasks(issue(), { limit: 100 }))

        assert.ok(Option.isSome(after))
        assert.equal(after.value.revision, boundary.issues[0]?.revision)
        assert.equal(after.value.tasks.length, loadedIds.length)

        const unchanged = after.value.tasks.find(row => row.id === target.id)
        assert.ok(unchanged)
        assert.equal(unchanged.text, change === "edit" ? "xx" : "x")
        assert.deepEqual(
          unchanged.status,
          change === "block" ? { _tag: "blocked", reason: "x" } : "todo",
        )
      })
    }))
}

test("an atomic multi-issue write persists stable tasks, edges, revisions and private history", async () =>
  fixture(async path => {
    let firstId = ""
    let secondId = ""
    await withStore(path, async store => {
      const saved = await run(
        store.apply(
          batch([
            { op: "add", issue: a, key: "first", text: "First requirement" },
            {
              op: "add",
              issue: b,
              key: "second",
              text: "Second requirement",
              dependsOn: [added("first")],
            },
            { op: "status", target: added("first"), status: "doing" },
            {
              op: "status",
              target: added("second", b),
              status: { _tag: "blocked", reason: "Awaiting external input" },
            },
          ]),
          context("multi"),
        ),
      )

      assert.equal(saved.kind, "saved")
      assert.equal(saved.receipt, "committed")
      assert.equal(saved.eventCount, 4)
      assert.equal(saved.issues.length, 2)

      const first = saved.created.find(item => item.key === "first")
      const second = saved.created.find(item => item.key === "second")
      assert.ok(first && second)

      firstId = first.id
      secondId = second.id
      assert.notEqual(firstId, secondId)
      assert.deepEqual(
        saved.changed.map(row => row.revision),
        [1, 1],
      )
    })
    await withStore(path, async store => {
      const first = await run(store.readTasks(issue(), { limit: 10 }))
      const second = await run(store.readTasks(issue(b), { limit: 10 }))
      assert.ok(Option.isSome(first) && Option.isSome(second))
      assert.equal(first.value.tasks[0]?.id, firstId)
      assert.equal(first.value.tasks[0]?.status, "doing")
      assert.equal(second.value.tasks[0]?.id, secondId)
      assert.deepEqual(second.value.tasks[0]?.status, {
        _tag: "blocked",
        reason: "Awaiting external input",
      })
    })
    sql(path, database => {
      assert.equal(
        database
          .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
          .get()?.count,
        4,
      )
      assert.deepEqual(
        database
          .prepare("SELECT task_id, depends_on_id FROM issue_plan_dependencies")
          .all()
          .map(row => [row.task_id, row.depends_on_id]),
        [[secondId, firstId]],
      )
    })
  }))

test("cross-issue transfer preserves task identity, state, dependency edges and history across reopen", async () =>
  fixture(async path => {
    let dependencyId = ""
    let movedId = ""
    let residentId = ""

    const seed = batch([
      { op: "add", issue: a, key: "dependency", text: "Source dependency" },
      {
        op: "add",
        issue: a,
        key: "moved",
        text: "Completed requirement",
        dependsOn: [added("dependency")],
      },
      {
        op: "add",
        issue: b,
        key: "resident",
        text: "Destination requirement",
        dependsOn: [added("moved")],
      },
      { op: "status", target: added("moved"), status: "done" },
      {
        op: "status",
        target: added("moved"),
        status: {
          _tag: "blocked",
          reason: "External input remains documented",
        },
      },
    ])
    await withStore(path, async store => {
      const original = await run(store.apply(seed, context("transfer-seed")))
      const dependency = original.created.find(row => row.key === "dependency")
      const moved = original.created.find(row => row.key === "moved")
      const resident = original.created.find(row => row.key === "resident")
      assert.ok(dependency && moved && resident)

      dependencyId = dependency.id
      movedId = moved.id
      residentId = resident.id

      let priorHistory: readonly unknown[] = []
      sql(path, database => {
        priorHistory = database
          .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
          .all()
      })
      assert.equal(priorHistory.length, 5)

      const saved = await run(
        store.apply(
          batch([{ op: "transfer", target: existing(movedId), toIssue: b }]),
          context("transfer-existing"),
        ),
      )

      assert.equal(saved.receipt, "committed")
      assert.equal(saved.eventCount, 1)
      assert.deepEqual(saved.created, [])
      assert.deepEqual(saved.changed, [
        { issue: issue(b), id: movedId, revision: 2, fields: ["issue"] },
      ])
      assert.equal(saved.issues.length, 2)

      for (const qualified of [a, b]) {
        assert.equal(
          saved.issues.find(
            plan =>
              plan.issue.repository === qualified.repository &&
              plan.issue.number === qualified.number,
          )?.revision,
          2,
        )
      }

      const source = await run(store.readTasks(issue(), { limit: 10 }))
      const destination = await run(store.readTasks(issue(b), { limit: 10 }))
      assert.ok(Option.isSome(source) && Option.isSome(destination))
      assert.deepEqual(
        source.value.tasks.map(task => task.id),
        [dependencyId],
      )
      assert.equal(destination.value.tasks.length, 2)
      assert.deepEqual(
        destination.value.tasks.find(task => task.id === movedId),
        {
          id: movedId,
          text: "Completed requirement",
          status: {
            _tag: "blocked",
            reason: "External input remains documented",
          },
        },
      )
      sql(path, database => {
        const history = database
          .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
          .all()
        assert.deepEqual(history.slice(0, priorHistory.length), priorHistory)
        assert.equal(history.length, priorHistory.length + 1)

        const transfer = history.at(-1)
        assert.ok(transfer && typeof transfer.payload_json === "string")
        assert.equal(transfer.task_id, movedId)
        assert.equal(transfer.kind, "transfer")

        const payload: unknown = JSON.parse(transfer.payload_json)
        assert.deepEqual(payload, {
          op: "transfer",
          operationIndex: 0,
          issue: b,
          id: movedId,
          splitFrom: a,
        })

        const edges = database
          .prepare("SELECT task_id, depends_on_id FROM issue_plan_dependencies")
          .all()
        assert.equal(edges.length, 2)
        assert.ok(
          edges.some(
            edge =>
              edge.task_id === movedId && edge.depends_on_id === dependencyId,
          ),
        )
        assert.ok(
          edges.some(
            edge =>
              edge.task_id === residentId && edge.depends_on_id === movedId,
          ),
        )
      })
      await errorCode(
        store.apply(
          batch([
            {
              op: "edit",
              target: existing(movedId),
              text: "Reject the stale owner",
            },
          ]),
          context("transfer-stale-owner"),
        ),
        "scope_mismatch",
      )
      const currentOwner = await run(
        store.apply(
          batch([
            {
              op: "status",
              target: existing(movedId, b),
              status: {
                _tag: "blocked",
                reason: "External input remains documented",
              },
            },
          ]),
          context("transfer-current-owner"),
        ),
      )

      assert.deepEqual(currentOwner.issues, [])
      assert.equal(currentOwner.eventCount, 0)

      const replay = await run(store.apply(seed, context("transfer-seed")))

      assert.equal(replay.receipt, "replayed")
      assert.equal(replay.batchId, original.batchId)
      assert.deepEqual(replay.created, original.created)
    })
    await withStore(path, async store => {
      const source = await run(store.readTasks(issue(), { limit: 10 }))
      const destination = await run(store.readTasks(issue(b), { limit: 10 }))
      assert.ok(Option.isSome(source) && Option.isSome(destination))
      assert.equal(source.value.revision, 2)
      assert.equal(destination.value.revision, 2)
      assert.deepEqual(
        source.value.tasks.map(task => task.id),
        [dependencyId],
      )
      assert.equal(destination.value.tasks.length, 2)
      assert.deepEqual(
        destination.value.tasks.find(task => task.id === movedId)?.status,
        { _tag: "blocked", reason: "External input remains documented" },
      )
    })
  }))

for (const omittedIndex of [0, 1]) {
  test(`transfer replay rejects an omitted affected issue revision: ${omittedIndex}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const seed = await run(
          store.apply(
            batch(
              [
                {
                  op: "add",
                  issue: a,
                  key: "source",
                  text: "Transfer requirement",
                },
              ],
              [a],
            ),
            context("receipt-transfer-seed"),
          ),
        )
        const task = seed.created[0]
        assert.ok(task)

        const transfer = batch([
          { op: "transfer", target: existing(task.id), toIssue: b },
        ])
        const transferContext = context("receipt-transfer")
        const saved = await run(store.apply(transfer, transferContext))
        assert.deepEqual(saved.issues, [
          { issue: a, revision: 2 },
          { issue: b, revision: 1 },
        ])
        sql(path, database => {
          const row = database
            .prepare("SELECT result_json FROM issue_plan_batches WHERE id = ?")
            .get(saved.batchId)
          assert.ok(row && typeof row.result_json === "string")

          const receipt: unknown = JSON.parse(row.result_json)
          assert.ok(
            typeof receipt === "object" &&
              receipt !== null &&
              "plans" in receipt,
          )
          assert.ok(Array.isArray(receipt.plans))
          assert.equal(receipt.plans.length, 2)
          receipt.plans.splice(omittedIndex, 1)
          database
            .prepare(
              "UPDATE issue_plan_batches SET result_json = ? WHERE id = ?",
            )
            .run(JSON.stringify(receipt), saved.batchId)
        })
        await errorCode(store.apply(transfer, transferContext), "corrupt_state")
      })
    }))
}

test("task transfer initializes destination issue state without a separate create operation", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const initial = await run(
        store.apply(
          batch(
            [
              {
                op: "add",
                issue: a,
                key: "source",
                text: "Move this requirement",
              },
            ],
            [a],
          ),
          context("fresh-destination-source"),
        ),
      )
      const task = initial.created[0]
      assert.ok(task)

      const moved = await run(
        store.apply(
          batch([{ op: "transfer", target: existing(task.id), toIssue: b }]),
          context("fresh-destination-transfer"),
        ),
      )

      assert.deepEqual(moved.issues, [
        { issue: a, revision: 2 },
        { issue: b, revision: 1 },
      ])
      assert.deepEqual(moved.created, [])

      const source = await run(store.readTasks(issue(), { limit: 10 }))
      const destination = await run(store.readTasks(issue(b), { limit: 10 }))
      assert.ok(Option.isSome(source) && Option.isSome(destination))
      assert.deepEqual(source.value.tasks, [])
      assert.deepEqual(
        destination.value.tasks.map(row => row.id),
        [task.id],
      )
    })
  }))

test("a failed late target leaves no issue state, task, receipt or history from the batch", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      await errorCode(
        store.apply(
          batch([
            {
              op: "add",
              issue: a,
              key: "first",
              text: "Must not partially persist",
            },
            {
              op: "status",
              target: existing("20000000-0000-4000-8000-000000000999", b),
              status: "done",
            },
          ]),
          context("missing"),
        ),
        "missing_task",
      )
      assert.ok(
        Option.isNone(await run(store.readTasks(issue(), { limit: 10 }))),
      )
    })
    sql(path, database => {
      for (const table of [
        "issue_plans",
        "issue_plan_tasks",
        "issue_plan_batches",
        "issue_plan_history",
      ])
        assert.equal(
          database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()
            ?.count,
          0,
        )
    })
  }))

test("cancellation policy is trusted context, not batch data, and failed cancellation rolls back additions", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const input = batch([
        { op: "add", issue: a, key: "new", text: "New task" },
        { op: "status", target: added("new"), status: "cancelled" },
      ])
      await errorCode(
        store.apply(input, context("worker-cancel")),
        "unauthorized",
      )
      assert.ok(
        Option.isNone(await run(store.readTasks(issue(), { limit: 10 }))),
      )
      const saved = await run(
        store.apply(input, context("owner-cancel", "owner-authorized")),
      )
      const task = saved.created[0]
      assert.ok(task)
      await errorCode(
        store.apply(
          batch([{ op: "status", target: existing(task.id), status: "todo" }]),
          context("worker-reopen"),
        ),
        "unauthorized",
      )
      await errorCode(
        store.apply(
          {
            ...batch([
              { op: "status", target: existing(task.id), status: "todo" },
            ]),
            authority: "owner",
          },
          context("forged"),
        ),
        "invalid_batch",
      )
    })
  }))

test("committed add receipts from the deployed base replay without rewriting stored truth", async () =>
  fixture(async path => {
    sql(path, database =>
      database.exec(
        "BEGIN; PRAGMA defer_foreign_keys = ON;\n" +
          readFileSync(
            new URL(
              "./test-fixtures/committed-add-receipt.sql",
              import.meta.url,
            ),
            "utf8",
          ) +
          "\nCOMMIT;",
      ),
    )
    chmodSync(path, 0o600)
    const target = issue({ repository: "owner/receipt-fixture", number: 1 })
    const input = {
      issues: [target],
      operations: [
        {
          op: "add",
          issue: target,
          key: "work",
          text: "Persisted requirement",
        },
      ],
    }
    const context: TaskApplyContext = {
      actorId: "receipt-fixture",
      requestId: "committed-add",
      now: 1000,
      cancellation: "forbidden",
    }
    await withStore(path, async store => {
      const receiptBefore = sql(path, database => {
        const row = database
          .prepare("SELECT result_json FROM issue_plan_batches")
          .get()
        assert.ok(row && typeof row.result_json === "string")
        return row.result_json
      })
      const result = await run(store.apply(input, context))
      assert.equal(result.receipt, "replayed")
      assert.equal(result.batchId, "15d347f4-b84f-4865-a6d1-9dc84a002e41")
      assert.deepEqual(result.changed[0]?.fields, [
        "text",
        "status",
        "dependsOn",
      ])
      assert.equal(receiptJson(path, result.batchId), receiptBefore)
      const page = await run(store.readTasks(target, { limit: 10 }))
      assert.ok(Option.isSome(page))
      assert.equal(page.value.revision, 1)
      assert.equal(page.value.tasks.length, 1)
      assert.equal(page.value.tasks[0]?.text, "Persisted requirement")
    })
  }))

test("host request identities replay saved receipts but reject changed batches", async () =>
  fixture(async path => {
    const input = batch([
      { op: "add", issue: a, key: "once", text: "Only once" },
    ])
    let batchId = ""
    let taskId = ""
    await withStore(path, async store => {
      const saved = await run(store.apply(input, context("once")))
      batchId = saved.batchId

      const created = saved.created[0]
      assert.ok(created)
      taskId = created.id
    })
    await withStore(path, async store => {
      const replay = await run(
        store.apply(input, { ...context("once"), now: 2_000 }),
      )
      assert.equal(replay.receipt, "replayed")
      assert.equal(replay.batchId, batchId)
      assert.equal(replay.created[0]?.id, taskId)
      await errorCode(
        store.apply(
          batch([
            { op: "add", issue: a, key: "once", text: "Different intent" },
          ]),
          context("once"),
        ),
        "request_conflict",
      )
    })
    sql(path, database => {
      assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM issue_plan_tasks").get()
          ?.count,
        1,
      )
      assert.equal(
        database
          .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
          .get()?.count,
        1,
      )
    })
  }))

test("request replay rejects a changed-field summary inconsistent with add history", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const input = batch(
        [{ op: "add", issue: a, key: "first", text: "Retain the requirement" }],
        [a],
      )
      const request = context("receipt-fields")
      const saved = await run(store.apply(input, request))
      assert.deepEqual(saved.changed[0]?.fields, [
        "text",
        "status",
        "dependsOn",
      ])

      const before = await run(store.readTasks(issue(), { limit: 10 }))
      sql(path, database => {
        const row = database
          .prepare("SELECT result_json FROM issue_plan_batches WHERE id = ?")
          .get(saved.batchId)
        assert.ok(row && typeof row.result_json === "string")
        const receipt: unknown = JSON.parse(row.result_json)
        assert.ok(
          typeof receipt === "object" &&
            receipt !== null &&
            "changed" in receipt,
        )
        assert.ok(Array.isArray(receipt.changed))
        const changed: unknown = receipt.changed[0]
        assert.ok(
          typeof changed === "object" &&
            changed !== null &&
            "fields" in changed,
        )
        changed.fields = ["status"]
        database
          .prepare("UPDATE issue_plan_batches SET result_json = ? WHERE id = ?")
          .run(JSON.stringify(receipt), saved.batchId)
      })
      await errorCode(store.apply(input, request), "corrupt_state")
      assert.deepEqual(
        await run(store.readTasks(issue(), { limit: 10 })),
        before,
      )
      sql(path, database => {
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
            .get()?.count,
          1,
        )
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_batches")
            .get()?.count,
          1,
        )
      })
    })
  }))

for (const omitted of ["text", "status", "dependsOn"]) {
  test(`add receipt requires its complete history field union: ${omitted}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const input = batch(
          [
            {
              op: "add",
              issue: a,
              key: "only",
              text: "Keep all changed fields",
            },
          ],
          [a],
        )
        const request = context(`missing-${omitted}`)
        const saved = await run(store.apply(input, request))
        const changed = saved.changed[0]
        assert.ok(changed)
        const before = await run(store.readTasks(issue(), { limit: 10 }))
        const forged = forgeReceiptFields(
          path,
          saved.batchId,
          changed.fields.filter(field => field !== omitted),
        )
        await errorCode(store.apply(input, request), "corrupt_state")
        assert.equal(receiptJson(path, saved.batchId), forged.tampered)
        assert.deepEqual(
          await run(store.readTasks(issue(), { limit: 10 })),
          before,
        )
        sql(path, database =>
          assert.equal(
            database
              .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
              .get()?.count,
            1,
          ),
        )
      })
    }))
}

for (const kind of ["status", "block", "transfer"]) {
  for (const corruption of ["extra", "substituted"]) {
    test(`${kind} receipt rejects ${corruption} recognized fields`, async () =>
      fixture(async path => {
        await withStore(path, async store => {
          const initial = await run(
            store.apply(
              batch(
                [
                  {
                    op: "add",
                    issue: a,
                    key: "task",
                    text: "Preserve the actual event",
                  },
                ],
                [a],
              ),
              context("field-event-seed"),
            ),
          )
          const task = initial.created[0]
          assert.ok(task)

          const operation =
            kind === "status"
              ? { op: "status", target: existing(task.id), status: "doing" }
              : kind === "block"
                ? {
                    op: "status",
                    target: existing(task.id),
                    status: {
                      _tag: "blocked",
                      reason: "Awaiting external input",
                    },
                  }
                : { op: "transfer", target: existing(task.id), toIssue: b }
          const input = batch([operation])
          const request = context("field-event")
          const saved = await run(store.apply(input, request))
          const changed = saved.changed[0]
          assert.ok(changed)
          assert.equal(changed.fields.length, 1)

          const owner = kind === "transfer" ? issue(b) : issue()
          const before = await run(store.readTasks(owner, { limit: 10 }))
          const fields =
            corruption === "extra" ? [...changed.fields, "text"] : ["text"]
          const forged = forgeReceiptFields(path, saved.batchId, fields)
          await errorCode(store.apply(input, request), "corrupt_state")
          assert.equal(receiptJson(path, saved.batchId), forged.tampered)
          assert.deepEqual(
            await run(store.readTasks(owner, { limit: 10 })),
            before,
          )
          sql(path, database =>
            assert.equal(
              database
                .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
                .get()?.count,
              2,
            ),
          )
        })
      }))
  }
}

for (const mode of ["text", "dependsOn", "both"]) {
  test(`edit receipt replays only its actual ${mode} field union after later mutations and reopen`, async () =>
    fixture(async path => {
      const original = await withStore(path, async store => {
        const seeded = await run(
          store.apply(
            batch(
              [
                { op: "add", issue: a, key: "dependency", text: "Dependency" },
                {
                  op: "add",
                  issue: a,
                  key: "work",
                  text: "Original requirement",
                  dependsOn: [added("dependency")],
                },
              ],
              [a],
            ),
            context("edit-fields-seed"),
          ),
        )
        const dependency = seeded.created.find(row => row.key === "dependency")
        const task = seeded.created.find(row => row.key === "work")
        assert.ok(dependency && task)

        const input = batch(
          [
            {
              op: "edit",
              target: existing(task.id),
              text:
                mode === "dependsOn"
                  ? "Original requirement"
                  : "x".repeat(5_000),
              dependsOn: mode === "text" ? [existing(dependency.id)] : [],
            },
          ],
          [a],
        )
        const request = context("edit-fields")
        const saved = await run(store.apply(input, request))

        const fields = mode === "both" ? ["text", "dependsOn"] : [mode]
        assert.deepEqual(saved.changed[0]?.fields, fields)
        if (mode !== "dependsOn")
          sql(path, database => {
            const row = database
              .prepare(
                "SELECT length(payload_json) AS size FROM issue_plan_history WHERE batch_id = ?",
              )
              .get(saved.batchId)
            assert.ok(row && typeof row.size === "number" && row.size > 4_096)
          })
        assert.deepEqual(
          (await run(store.apply(input, request))).changed,
          saved.changed,
        )
        const wrong =
          mode === "both" ? [["text"], ["dependsOn"]] : [["text", "dependsOn"]]
        for (const fields of wrong) {
          const forged = forgeReceiptFields(path, saved.batchId, fields)
          const before = await run(store.readTasks(issue(), { limit: 10 }))
          await errorCode(store.apply(input, request), "corrupt_state")
          assert.equal(receiptJson(path, saved.batchId), forged.tampered)
          assert.deepEqual(
            await run(store.readTasks(issue(), { limit: 10 })),
            before,
          )
          writeReceiptJson(path, saved.batchId, forged.original)
        }
        await run(
          store.apply(
            batch([
              {
                op: "edit",
                target: existing(task.id),
                text: "Later requirement",
                dependsOn: [],
              },
              { op: "status", target: existing(task.id), status: "done" },
              { op: "transfer", target: existing(task.id), toIssue: b },
            ]),
            context("after-edit-fields"),
          ),
        )

        return { input, request, saved }
      })
      await withStore(path, async store => {
        const replay = await run(store.apply(original.input, original.request))
        assert.equal(replay.receipt, "replayed")
        assert.deepEqual(replay.changed, original.saved.changed)
        assert.deepEqual(replay.issues, original.saved.issues)
      })
    }))
}

test("receipt field unions retain net-zero events but exclude no-op edit requests", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const seeded = await run(
        store.apply(
          batch(
            [
              { op: "add", issue: a, key: "first", text: "First dependency" },
              { op: "add", issue: a, key: "second", text: "Second dependency" },
              {
                op: "add",
                issue: a,
                key: "work",
                text: "Original",
                dependsOn: [added("first"), added("second")],
              },
            ],
            [a],
          ),
          context("union-seed"),
        ),
      )
      const first = seeded.created.find(row => row.key === "first")
      const second = seeded.created.find(row => row.key === "second")
      const task = seeded.created.find(row => row.key === "work")
      assert.ok(first && second && task)

      const noOp = {
        op: "edit",
        target: existing(task.id),
        text: "Original",
        dependsOn: [existing(second.id), existing(first.id)],
      }
      const unchangedInput = batch([noOp], [a])
      const unchangedContext = context("union-no-op")
      const unchanged = await run(store.apply(unchangedInput, unchangedContext))
      assert.deepEqual(unchanged.changed, [])
      assert.equal(unchanged.eventCount, 0)
      assert.deepEqual(
        (await run(store.apply(unchangedInput, unchangedContext))).changed,
        [],
      )
      const input = batch([
        noOp,
        { op: "edit", target: existing(task.id), text: "Temporary" },
        { op: "edit", target: existing(task.id), text: "Original" },
        { op: "status", target: existing(task.id), status: "doing" },
        { op: "status", target: existing(task.id), status: "todo" },
        {
          op: "status",
          target: existing(task.id),
          status: { _tag: "blocked", reason: "Temporary input" },
        },
        { op: "status", target: existing(task.id), status: "todo" },
        { op: "transfer", target: existing(task.id), toIssue: b },
        { op: "transfer", target: existing(task.id, b), toIssue: a },
      ])
      const request = context("union-net-zero")
      const saved = await run(store.apply(input, request))
      assert.equal(saved.eventCount, 8)

      const changed = saved.changed[0]
      assert.ok(changed)
      assert.deepEqual(changed.fields, ["text", "status", "issue"])
      assert.deepEqual(
        (await run(store.apply(input, request))).changed,
        saved.changed,
      )
      const before = await run(store.readTasks(issue(), { limit: 10 }))
      const forged = forgeReceiptFields(path, saved.batchId, [
        ...changed.fields,
        "dependsOn",
      ])
      await errorCode(store.apply(input, request), "corrupt_state")
      assert.deepEqual(
        await run(store.readTasks(issue(), { limit: 10 })),
        before,
      )
      assert.equal(receiptJson(path, saved.batchId), forged.tampered)
      sql(path, database =>
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
            .get()?.count,
          11,
        ),
      )
    })
  }))

test("receipt field reconciliation is per task rather than a batch-wide union", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const seeded = await run(
        store.apply(
          batch(
            [
              { op: "add", issue: a, key: "first", text: "First" },
              { op: "add", issue: a, key: "second", text: "Second" },
            ],
            [a],
          ),
          context("per-task-seed"),
        ),
      )
      const first = seeded.created[0]
      const second = seeded.created[1]
      assert.ok(first && second)

      const input = batch(
        [
          { op: "edit", target: existing(first.id), text: "Updated first" },
          {
            op: "status",
            target: existing(second.id),
            status: { _tag: "blocked", reason: "Missing external input" },
          },
        ],
        [a],
      )
      const request = context("per-task-fields")
      const saved = await run(store.apply(input, request))
      assert.deepEqual(saved.changed[0]?.fields, ["text"])
      assert.deepEqual(saved.changed[1]?.fields, ["status"])
      forgeReceiptFields(path, saved.batchId, ["status"], 0)

      const forged = forgeReceiptFields(path, saved.batchId, ["text"], 1)
      const before = await run(store.readTasks(issue(), { limit: 10 }))
      await errorCode(store.apply(input, request), "corrupt_state")
      assert.equal(receiptJson(path, saved.batchId), forged.tampered)
      assert.deepEqual(
        await run(store.readTasks(issue(), { limit: 10 })),
        before,
      )
      sql(path, database =>
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
            .get()?.count,
          4,
        ),
      )
    })
  }))

test("new task edit and transfer events replay their full union after returning to the creation issue", async () =>
  fixture(async path => {
    const input = batch([
      { op: "add", issue: a, key: "new", text: "Original" },
      { op: "transfer", target: added("new"), toIssue: b },
      { op: "edit", target: added("new"), text: "Updated after transfer" },
      { op: "transfer", target: added("new"), toIssue: a },
    ])
    const request = context("new-task-union")
    const saved = await withStore(path, async store => {
      const result = await run(store.apply(input, request))
      assert.deepEqual(result.changed[0]?.fields, [
        "text",
        "status",
        "dependsOn",
        "issue",
      ])
      assert.equal(result.eventCount, 4)

      return result
    })
    await withStore(path, async store => {
      const replay = await run(store.apply(input, request))

      assert.equal(replay.receipt, "replayed")
      assert.deepEqual(replay.changed, saved.changed)
      assert.deepEqual(replay.created, saved.created)
      assert.deepEqual(replay.issues, saved.issues)
    })
  }))

for (const noOp of ["text", "empty dependencies", "reordered dependencies"]) {
  test(`receipt reconciliation rejects forged no-op edit contribution: ${noOp}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const seed = await run(
          store.apply(
            batch(
              [
                { op: "add", issue: a, key: "first", text: "First dependency" },
                {
                  op: "add",
                  issue: a,
                  key: "second",
                  text: "Second dependency",
                },
                {
                  op: "add",
                  issue: a,
                  key: "work",
                  text: "Original",
                  dependsOn:
                    noOp === "empty dependencies"
                      ? []
                      : [added("first"), added("second")],
                },
              ],
              [a],
            ),
            context("no-op-contribution-seed"),
          ),
        )
        const first = seed.created[0]
        const second = seed.created[1]
        const task = seed.created[2]
        assert.ok(first && second && task)

        const input = batch(
          [
            {
              op: "edit",
              target: existing(task.id),
              text: noOp === "text" ? "Original" : "Updated",
              dependsOn:
                noOp === "reordered dependencies"
                  ? [existing(first.id), existing(second.id)]
                  : [],
            },
          ],
          [a],
        )
        const request = context("no-op-contribution")
        const saved = await run(store.apply(input, request))
        sql(path, database => {
          const row = database
            .prepare(
              "SELECT payload_json FROM issue_plan_history WHERE batch_id = ?",
            )
            .get(saved.batchId)
          assert.ok(row && typeof row.payload_json === "string")
          const payload: unknown = JSON.parse(row.payload_json)
          assert.ok(
            typeof payload === "object" &&
              payload !== null &&
              "changes" in payload &&
              Array.isArray(payload.changes),
          )
          payload.changes.push(
            noOp === "text"
              ? { field: "text", before: "Original", after: "Original" }
              : {
                  field: "dependsOn",
                  before:
                    noOp === "empty dependencies" ? [] : [first.id, second.id],
                  after:
                    noOp === "empty dependencies" ? [] : [second.id, first.id],
                },
          )
          database
            .prepare(
              "UPDATE issue_plan_history SET payload_json = ? WHERE batch_id = ?",
            )
            .run(JSON.stringify(payload), saved.batchId)
        })
        const forged = forgeReceiptFields(path, saved.batchId, [
          "text",
          "dependsOn",
        ])
        const before = await run(store.readTasks(issue(), { limit: 10 }))
        await errorCode(store.apply(input, request), "corrupt_state")
        assert.equal(receiptJson(path, saved.batchId), forged.tampered)
        assert.deepEqual(
          await run(store.readTasks(issue(), { limit: 10 })),
          before,
        )
        sql(path, database =>
          assert.equal(
            database
              .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
              .get()?.count,
            4,
          ),
        )
      })
    }))
}

for (const status of ["todo", { _tag: "blocked", reason: "Waiting" }]) {
  test(`receipt reconciliation rejects forged no-op ${JSON.stringify(status)} contribution`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const seed = await run(
          store.apply(
            batch(
              [
                { op: "add", issue: a, key: "work", text: "Original" },
                {
                  op: "status",
                  target: { issue: a, task: { kind: "added", key: "work" } },
                  status,
                },
              ],
              [a],
            ),
            context("other-no-op-seed"),
          ),
        )
        const task = seed.created[0]
        assert.ok(task)

        const noOp = { op: "status", target: existing(task.id), status }
        const input = batch(
          [{ op: "edit", target: existing(task.id), text: "Updated" }, noOp],
          [a],
        )
        const request = context("other-no-op")
        const saved = await run(store.apply(input, request))
        assert.equal(saved.eventCount, 1)

        const payload = {
          op: "status",
          operationIndex: 1,
          issue: a,
          id: task.id,
          before: status,
          after: status,
        }
        sql(path, database =>
          database
            .prepare(
              "INSERT INTO issue_plan_history (batch_id, plan_id, task_id, operation_index, kind, recorded_at, payload_json) SELECT batch_id, plan_id, task_id, 1, ?, recorded_at, ? FROM issue_plan_history WHERE batch_id = ? LIMIT 1",
            )
            .run("status", JSON.stringify(payload), saved.batchId),
        )
        const receipt: unknown = JSON.parse(receiptJson(path, saved.batchId))
        assert.ok(typeof receipt === "object" && receipt !== null)
        Object.assign(receipt, { eventCount: 2 })
        writeReceiptJson(path, saved.batchId, JSON.stringify(receipt))
        const forged = forgeReceiptFields(path, saved.batchId, [
          "text",
          "status",
        ])
        const before = await run(store.readTasks(issue(), { limit: 10 }))
        await errorCode(store.apply(input, request), "corrupt_state")
        assert.equal(receiptJson(path, saved.batchId), forged.tampered)
        assert.deepEqual(
          await run(store.readTasks(issue(), { limit: 10 })),
          before,
        )
        sql(path, database =>
          assert.equal(
            database
              .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
              .get()?.count,
            typeof status === "string" ? 3 : 4,
          ),
        )
      })
    }))
}

for (const kind of ["text", "dependsOn", "status", "blocked"]) {
  test(`receipt reconciliation rejects ${kind} history result inconsistent with the request`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const seed = await run(
          store.apply(
            batch(
              [
                { op: "add", issue: a, key: "first", text: "First dependency" },
                {
                  op: "add",
                  issue: a,
                  key: "second",
                  text: "Second dependency",
                },
                { op: "add", issue: a, key: "work", text: "Original" },
              ],
              [a],
            ),
            context("request-result-seed"),
          ),
        )
        const first = seed.created[0]
        const second = seed.created[1]
        const task = seed.created[2]
        assert.ok(first && second && task)

        const operation =
          kind === "text"
            ? { op: "edit", target: existing(task.id), text: "Updated" }
            : kind === "dependsOn"
              ? {
                  op: "edit",
                  target: existing(task.id),
                  dependsOn: [existing(first.id)],
                }
              : kind === "status"
                ? { op: "status", target: existing(task.id), status: "doing" }
                : {
                    op: "status",
                    target: existing(task.id),
                    status: { _tag: "blocked", reason: "Waiting" },
                  }
        const input = batch([operation], [a])
        const request = context("request-result")
        const saved = await run(store.apply(input, request))
        const before = await run(store.readTasks(issue(), { limit: 10 }))
        const receipt = receiptJson(path, saved.batchId)
        sql(path, database => {
          const row = database
            .prepare(
              "SELECT payload_json FROM issue_plan_history WHERE batch_id = ?",
            )
            .get(saved.batchId)
          assert.ok(row && typeof row.payload_json === "string")
          const payload: unknown = JSON.parse(row.payload_json)
          assert.ok(typeof payload === "object" && payload !== null)
          if (kind === "text" || kind === "dependsOn") {
            assert.ok("changes" in payload && Array.isArray(payload.changes))

            const change: unknown = payload.changes[0]
            assert.ok(
              typeof change === "object" &&
                change !== null &&
                "after" in change,
            )
            change.after = kind === "text" ? "Other text" : [second.id]
          } else
            Object.assign(payload, {
              after:
                kind === "status"
                  ? "done"
                  : { _tag: "blocked", reason: "Other input" },
            })
          database
            .prepare(
              "UPDATE issue_plan_history SET payload_json = ? WHERE batch_id = ?",
            )
            .run(JSON.stringify(payload), saved.batchId)
        })
        await errorCode(store.apply(input, request), "corrupt_state")
        assert.deepEqual(
          await run(store.readTasks(issue(), { limit: 10 })),
          before,
        )
        assert.equal(receiptJson(path, saved.batchId), receipt)
      })
    }))
}

test("edit receipt resolves creation-qualified dependency aliases after dependency transfers", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const seed = await run(
        store.apply(
          batch(
            [{ op: "add", issue: a, key: "work", text: "Requirement" }],
            [a],
          ),
          context("dependency-alias-seed"),
        ),
      )
      const task = seed.created[0]
      assert.ok(task)

      const input = batch([
        { op: "add", issue: a, key: "dependency", text: "New dependency" },
        { op: "transfer", target: added("dependency"), toIssue: b },
        {
          op: "edit",
          target: existing(task.id),
          dependsOn: [added("dependency")],
        },
      ])
      const request = context("dependency-alias")
      const saved = await run(store.apply(input, request))
      const dependency = saved.created[0]
      assert.ok(dependency)
      assert.deepEqual(saved.changed.find(row => row.id === task.id)?.fields, [
        "dependsOn",
      ])
      await run(
        store.apply(
          batch([
            { op: "edit", target: existing(task.id), dependsOn: [] },
            { op: "transfer", target: existing(dependency.id, b), toIssue: a },
          ]),
          context("after-dependency-alias"),
        ),
      )
      const replay = await run(store.apply(input, request))
      assert.equal(replay.receipt, "replayed")
      assert.deepEqual(replay.changed, saved.changed)
      assert.deepEqual(replay.created, saved.created)
    })
  }))

for (const corruption of [
  "empty changes",
  "duplicate field",
  "wrong owner",
  "wrong task",
  "wrong index",
  "unrequested field",
  "invalid JSON",
  "oversized payload",
]) {
  test(`receipt reconciliation rejects malformed edit history: ${corruption}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const seed = await run(
          store.apply(
            batch(
              [
                { op: "add", issue: a, key: "dependency", text: "Dependency" },
                { op: "add", issue: a, key: "work", text: "Original" },
              ],
              [a],
            ),
            context("malformed-edit-seed"),
          ),
        )
        const dependency = seed.created[0]
        const task = seed.created[1]
        assert.ok(dependency && task)

        const input = batch(
          [{ op: "edit", target: existing(task.id), text: "Updated" }],
          [a],
        )
        const request = context("malformed-edit")
        const saved = await run(store.apply(input, request))
        const before = await run(store.readTasks(issue(), { limit: 10 }))
        const receiptBefore = receiptJson(path, saved.batchId)

        sql(path, database => {
          const row = database
            .prepare(
              "SELECT payload_json FROM issue_plan_history WHERE batch_id = ?",
            )
            .get(saved.batchId)
          assert.ok(row && typeof row.payload_json === "string")
          const payload: unknown = JSON.parse(row.payload_json)
          assert.ok(
            typeof payload === "object" &&
              payload !== null &&
              "changes" in payload,
          )
          assert.ok(Array.isArray(payload.changes))
          if (corruption === "empty changes") payload.changes = []
          else if (corruption === "duplicate field")
            payload.changes = [payload.changes[0], payload.changes[0]]
          else if (corruption === "wrong owner")
            Object.assign(payload, { issue: b })
          else if (corruption === "wrong task")
            Object.assign(payload, { id: dependency.id })
          else if (corruption === "wrong index")
            Object.assign(payload, { operationIndex: 999 })
          else if (corruption === "unrequested field")
            payload.changes = [
              { field: "dependsOn", before: [], after: [dependency.id] },
            ]
          else if (corruption === "oversized payload")
            payload.changes = [
              {
                field: "text",
                before: "x".repeat(2_097_153),
                after: "Updated",
              },
            ]

          const encoded =
            corruption === "invalid JSON" ? "{" : JSON.stringify(payload)
          database
            .prepare(
              "UPDATE issue_plan_history SET payload_json = ? WHERE batch_id = ?",
            )
            .run(encoded, saved.batchId)
        })
        if (corruption === "unrequested field")
          forgeReceiptFields(path, saved.batchId, ["dependsOn"])
        const stored = receiptJson(path, saved.batchId)
        await errorCode(store.apply(input, request), "corrupt_state")
        assert.deepEqual(
          await run(store.readTasks(issue(), { limit: 10 })),
          before,
        )
        assert.equal(receiptJson(path, saved.batchId), stored)
        if (corruption !== "unrequested field")
          assert.equal(stored, receiptBefore)
        sql(path, database =>
          assert.equal(
            database
              .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
              .get()?.count,
            3,
          ),
        )
      })
    }))
}

for (const corruption of ["task identities", "event count"] as const) {
  test(`request replay rejects a saved receipt with corrupted ${corruption}`, async () =>
    fixture(async path => {
      const input = batch([
        { op: "add", issue: a, key: "once", text: "One task" },
      ])
      await withStore(path, async store => {
        await run(store.apply(input, context("corrupt-receipt")))
      })
      sql(path, database => {
        const json = database
          .prepare("SELECT result_json FROM issue_plan_batches")
          .get()?.result_json
        assert.ok(typeof json === "string")
        const saved: unknown = JSON.parse(json)
        assert.ok(typeof saved === "object" && saved !== null)

        if (corruption === "event count") {
          assert.ok("eventCount" in saved)
          saved.eventCount = 0
        } else {
          assert.ok("changed" in saved && "created" in saved)
          for (const rows of [saved.changed, saved.created]) {
            assert.ok(Array.isArray(rows))

            const first: unknown = rows[0]
            assert.ok(
              typeof first === "object" && first !== null && "id" in first,
            )
            first.id = "20000000-0000-4000-8000-000000000999"
          }
        }

        database
          .prepare("UPDATE issue_plan_batches SET result_json = ?")
          .run(JSON.stringify(saved))
      })
      await withStore(path, async store => {
        await errorCode(
          store.apply(input, context("corrupt-receipt")),
          "corrupt_state",
        )
      })
    }))
}

for (const table of [
  "issue_plan_batches",
  "issue_plans",
  "issue_plan_tasks",
  "issue_plan_history",
  "issue_plan_dependencies",
] as const) {
  test(`a suppressed ${table} insert rolls the entire task batch back`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        sql(path, database => {
          database.exec(
            `CREATE TRIGGER fixture_suppress_insert BEFORE INSERT ON ${table} BEGIN SELECT RAISE(IGNORE); END;`,
          )
        })
        await errorCode(
          store.apply(
            batch([
              { op: "add", issue: a, key: "first", text: "First" },
              {
                op: "add",
                issue: b,
                key: "second",
                text: "Second",
                dependsOn: [added("first")],
              },
            ]),
            context("suppressed-insert"),
          ),
          "corrupt_state",
        )
        assert.ok(
          Option.isNone(await run(store.readTasks(issue(), { limit: 10 }))),
        )
        assert.ok(
          Option.isNone(await run(store.readTasks(issue(b), { limit: 10 }))),
        )
      })
      sql(path, database => {
        for (const name of [
          "issue_plans",
          "issue_plan_tasks",
          "issue_plan_batches",
          "issue_plan_dependencies",
          "issue_plan_history",
        ]) {
          assert.equal(
            database.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get()
              ?.count,
            0,
          )
        }
      })
    }))
}

for (const [table, mutation] of [
  [
    "issue_plans",
    "UPDATE issue_plans SET revision = revision + 1 WHERE id = NEW.id",
  ],
  [
    "issue_plan_tasks",
    "UPDATE issue_plan_tasks SET text = 'Silently changed' WHERE id = NEW.id",
  ],
  [
    "issue_plan_history",
    "DELETE FROM issue_plan_history WHERE batch_id = NEW.batch_id AND operation_index = NEW.operation_index",
  ],
  [
    "issue_plan_dependencies",
    "DELETE FROM issue_plan_dependencies WHERE task_id = NEW.task_id AND depends_on_id = NEW.depends_on_id",
  ],
] as const) {
  test(`post-write reconciliation rejects a changed ${table} projection`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        sql(path, database => {
          database.exec(
            `CREATE TRIGGER fixture_change_projection AFTER INSERT ON ${table} BEGIN ${mutation}; END;`,
          )
        })
        await errorCode(
          store.apply(
            batch([
              { op: "add", issue: a, key: "first", text: "First" },
              {
                op: "add",
                issue: b,
                key: "second",
                text: "Second",
                dependsOn: [added("first")],
              },
            ]),
            context("changed-projection"),
          ),
          "corrupt_state",
        )
        assert.ok(
          Option.isNone(await run(store.readTasks(issue(), { limit: 10 }))),
        )
        assert.ok(
          Option.isNone(await run(store.readTasks(issue(b), { limit: 10 }))),
        )
      })
      sql(path, database => {
        for (const name of [
          "issue_plans",
          "issue_plan_tasks",
          "issue_plan_batches",
          "issue_plan_dependencies",
          "issue_plan_history",
        ]) {
          assert.equal(
            database.prepare(`SELECT COUNT(*) AS count FROM ${name}`).get()
              ?.count,
            0,
          )
        }
      })
    }))
}

for (const field of ["text", "repository", "plan_id"] as const) {
  test(`single-task lookup bounds ${field} before driver materialization`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const saved = await run(
          store.apply(
            batch([
              { op: "add", issue: b, key: "dependency", text: "Dependency" },
              {
                op: "add",
                issue: a,
                key: "main",
                text: "Main",
                dependsOn: [
                  { issue: b, task: { kind: "added", key: "dependency" } },
                ],
              },
            ]),
            context("bounded-task-detail"),
          ),
        )

        const main = saved.created.find(task => task.key === "main")
        const dependency = saved.created.find(task => task.key === "dependency")
        assert.ok(main && dependency)

        const envelope =
          3 * (field === "text" ? 131_072 : field === "repository" ? 140 : 36)
        const oversized = "x".repeat(envelope + 1)

        sql(path, database => {
          database.exec("PRAGMA foreign_keys = OFF")
          database.exec("PRAGMA ignore_check_constraints = ON")

          if (field === "text")
            database
              .prepare("UPDATE issue_plan_tasks SET text = ? WHERE id = ?")
              .run(oversized, main.id)
          else if (field === "repository")
            database
              .prepare(
                "UPDATE issue_plans SET repository = ? WHERE repository = ? AND issue_number = ?",
              )
              .run(oversized, b.repository, b.number)
          else {
            database
              .prepare(
                "UPDATE issue_plans SET id = ? WHERE repository = ? AND issue_number = ?",
              )
              .run(oversized, b.repository, b.number)
            database
              .prepare("UPDATE issue_plan_tasks SET plan_id = ? WHERE id = ?")
              .run(oversized, dependency.id)
          }
        })

        const observed = await observeReads(
          query =>
            query.includes(
              field === "text"
                ? "FROM issue_plan_tasks WHERE plan_id = ? AND id = ?"
                : "FROM issue_plan_dependencies d",
            ),
          () => run(Effect.either(store.readTask(issue(), main.id))),
        )

        assert.ok(Either.isLeft(observed.value))
        assert.equal(observed.value.left.code, "corrupt_state")
        assert.ok(
          materializedStrings(observed.reads, field).every(
            value => value.length <= envelope,
          ),
        )

        if (field !== "text")
          sql(path, database => {
            for (const query of new Set(
              observed.reads.map(read => read.query),
            )) {
              const details = database
                .prepare(`EXPLAIN QUERY PLAN ${query}`)
                .all(main.id, 1_001)
                .map(row => {
                  assert.ok(typeof row.detail === "string")
                  return row.detail
                })

              assert.ok(
                details.some(detail => detail.includes("SEARCH d")),
                details.join("\n"),
              )
              assert.ok(
                details.every(detail => !detail.includes("TEMP B-TREE")),
                details.join("\n"),
              )
            }
          })
      })
    }))
}

test("incremental history preserves sparse operation indices and indexed reads across reopen", async () =>
  fixture(async path => {
    const historical = await withStore(path, async store => {
      const seeded = await run(
        store.apply(
          batch([{ op: "add", issue: a, key: "one", text: "One" }]),
          context("sparse-history-seed"),
        ),
      )
      const created = seeded.created[0]
      assert.ok(created)
      const target = existing(created.id)
      const input = batch([
        { op: "status", target, status: "todo" },
        { op: "status", target, status: "doing" },
        { op: "status", target, status: "doing" },
        { op: "status", target, status: "todo" },
      ])
      const request = context("sparse-history")
      const saved = await run(store.apply(input, request))
      assert.equal(saved.eventCount, 2)
      await run(
        store.apply(
          batch([{ op: "status", target, status: "doing" }]),
          context("later-sparse-history"),
        ),
      )

      return { input, request, saved }
    })
    await withStore(path, async store => {
      const observed = await observeReads(
        query => query.includes("FROM issue_plan_history h LEFT JOIN"),
        () => run(store.apply(historical.input, historical.request)),
      )
      assert.deepEqual(observed.value, {
        ...historical.saved,
        receipt: "replayed",
      })
      assert.ok(observed.reads.length > 0)
      sql(path, database => {
        for (const query of new Set(observed.reads.map(read => read.query))) {
          const parameters = query.startsWith("SELECT COUNT(*)")
            ? [historical.saved.batchId, 1_001]
            : query.includes("h.operation_index > ?")
              ? [historical.saved.batchId, 1]
              : [historical.saved.batchId]
          const details = database
            .prepare(`EXPLAIN QUERY PLAN ${query}`)
            .all(...parameters)
            .map(row => {
              assert.ok(typeof row.detail === "string")
              return row.detail
            })
          assert.ok(
            details.some(detail => detail.includes("SEARCH h")),
            details.join("\n"),
          )
          assert.ok(
            details.every(detail => !detail.includes("TEMP B-TREE")),
            details.join("\n"),
          )
          if (query.includes("h.operation_index > ?"))
            assert.ok(
              details.some(detail => detail.includes("operation_index>?")),
              details.join("\n"),
            )
        }
      })
    })
  }))

for (const corruption of [
  "missing",
  "extra",
  "negative",
  "out-of-range",
] as const) {
  test(`incremental history rejects ${corruption} event indices`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const seeded = await run(
          store.apply(
            batch([{ op: "add", issue: a, key: "one", text: "One" }]),
            context("corrupt-count-seed"),
          ),
        )
        const created = seeded.created[0]
        assert.ok(created)
        const target = existing(created.id)
        const input = batch([
          { op: "status", target, status: "todo" },
          { op: "status", target, status: "doing" },
          { op: "status", target, status: "doing" },
          { op: "status", target, status: "todo" },
        ])
        const request = context("corrupt-history-count")
        const saved = await run(store.apply(input, request))
        sql(path, database => {
          if (corruption === "missing")
            database
              .prepare(
                "DELETE FROM issue_plan_history WHERE batch_id = ? AND operation_index = 1",
              )
              .run(saved.batchId)
          else if (corruption === "extra")
            database
              .prepare(
                `
            INSERT INTO issue_plan_history (sequence, batch_id, plan_id, task_id, operation_index, kind, recorded_at, payload_json)
            SELECT (SELECT MAX(sequence) + 1 FROM issue_plan_history), batch_id, plan_id, task_id, 2, kind, recorded_at, payload_json
            FROM issue_plan_history WHERE batch_id = ? AND operation_index = 1
          `,
              )
              .run(saved.batchId)
          else {
            database.exec("PRAGMA ignore_check_constraints = ON")
            database
              .prepare(
                "UPDATE issue_plan_history SET operation_index = ? WHERE batch_id = ? AND operation_index = 1",
              )
              .run(corruption === "negative" ? -1 : 999, saved.batchId)
          }
        })
        const observed = await observeReads(
          query => query.includes("AS state_payload"),
          () => run(Effect.either(store.apply(input, request))),
        )
        assert.ok(Either.isLeft(observed.value))
        assert.equal(observed.value.left.code, "corrupt_state")
        if (corruption === "missing" || corruption === "extra")
          assert.equal(
            observed.reads.length,
            0,
            "Count mismatch fetched history payloads",
          )
      })
    }))
}

for (const kind of ["edit", "status", "block"] as const) {
  test(`history replay rejects a raw NUL suffix without silently truncating ${kind}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const seeded = await run(
          store.apply(
            batch([{ op: "add", issue: a, key: "one", text: "One" }]),
            context("history-seed"),
          ),
        )
        const created = seeded.created[0]
        assert.ok(created)
        const target = existing(created.id)
        const input = batch([
          kind === "edit"
            ? { op: "edit", target, text: "Changed" }
            : kind === "status"
              ? { op: "status", target, status: "doing" }
              : {
                  op: "status",
                  target,
                  status: { _tag: "blocked", reason: "Blocked" },
                },
        ])
        const request = context("nul-suffixed-history")
        const saved = await run(store.apply(input, request))
        const invalid = historyJson(path, saved.batchId) + "\u0000trailing junk"
        writeHistoryJson(path, saved.batchId, invalid)
        await errorCode(store.apply(input, request), "corrupt_state")
        assert.equal(historyJson(path, saved.batchId), invalid)
      })
    }))
}

for (const [field, units] of [
  ["plan_id", 36],
  ["task_id", 36],
  ["kind", 8],
] as const) {
  test(`history headers bound ${field} before driver materialization`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const input = batch([{ op: "add", issue: a, key: "one", text: "One" }])
        const request = context("bounded-history-header")
        const saved = await run(store.apply(input, request))

        const envelope = 3 * units
        const oversized = "x".repeat(envelope + 1)
        sql(path, database => {
          database.exec("PRAGMA foreign_keys = OFF")
          database.exec("PRAGMA ignore_check_constraints = ON")
          if (field === "task_id") {
            const created = saved.created[0]
            assert.ok(created)
            database
              .prepare("UPDATE issue_plan_tasks SET id = ? WHERE id = ?")
              .run(oversized, created.id)
          }
          database
            .prepare(
              `UPDATE issue_plan_history SET ${field} = ? WHERE batch_id = ?`,
            )
            .run(oversized, saved.batchId)
        })
        const observed = await observeReads(
          query => query.includes("AS persisted_task_id"),
          () => run(Effect.either(store.apply(input, request))),
        )
        assert.ok(Either.isLeft(observed.value))
        assert.equal(observed.value.left.code, "corrupt_state")
        assert.ok(
          materializedStrings(observed.reads, field).every(
            value => value.length <= envelope,
          ),
        )
        if (field === "task_id")
          assert.ok(
            materializedStrings(observed.reads, "persisted_task_id").every(
              value => value.length <= envelope,
            ),
          )
      })
    }))
}

test("transfer history bounds the complete NUL-suffixed payload before materialization", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const seeded = await run(
        store.apply(
          batch([{ op: "add", issue: a, key: "one", text: "One" }]),
          context("transfer-history-seed"),
        ),
      )
      const created = seeded.created[0]
      assert.ok(created)
      const input = batch([
        { op: "transfer", target: existing(created.id), toIssue: b },
      ])
      const request = context("bounded-transfer-history")
      const saved = await run(store.apply(input, request))

      const envelope = 3 * 4_096
      writeHistoryJson(
        path,
        saved.batchId,
        historyJson(path, saved.batchId) + "\u0000" + "x".repeat(envelope + 1),
      )
      const observed = await observeReads(
        query => query.includes("AS transfer_payload"),
        () => run(Effect.either(store.apply(input, request))),
      )
      assert.ok(Either.isLeft(observed.value))
      assert.equal(observed.value.left.code, "corrupt_state")
      assert.ok(
        materializedStrings(observed.reads, "transfer_payload").every(
          value => value.length <= envelope,
        ),
      )
    })
  }))

for (const encoding of ["UTF-8", "UTF-16le", "UTF-16be"] as const) {
  test(`history reads materialize one padded payload at a time without changing acceptance: ${encoding}`, async () =>
    fixture(async path => {
      sql(path, database =>
        database.exec(
          `PRAGMA encoding = '${encoding}'; CREATE TABLE fixture_encoding (value INTEGER) STRICT;`,
        ),
      )
      chmodSync(path, 0o600)
      await withStore(path, async store => {
        const seeded = await run(
          store.apply(
            batch([{ op: "add", issue: a, key: "one", text: "One" }]),
            context("stream-history-seed"),
          ),
        )
        const created = seeded.created[0]
        assert.ok(created)
        const target = existing(created.id)
        const input = batch([
          { op: "status", target, status: "doing" },
          { op: "status", target, status: "todo" },
          { op: "status", target, status: "doing" },
        ])
        const request = context("padded-history")
        const saved = await run(store.apply(input, request))
        for (let index = 0; index < 3; index += 1) {
          const original = historyJson(path, saved.batchId, index)
          const alternate = original.replace(
            '"op":"status"',
            `"op":${JSON.stringify("界\u0000🦆")},"op":"status"`,
          )
          assert.notEqual(alternate, original)
          assert.ok(alternate.length < 2_097_152)
          writeHistoryJson(
            path,
            saved.batchId,
            alternate + " ".repeat(2_097_152 - alternate.length),
            index,
          )
        }
        const observed = await observeReads(
          query => query.includes("AS state_payload"),
          () => run(store.apply(input, request)),
        )
        assert.deepEqual(observed.value, { ...saved, receipt: "replayed" })
        assert.ok(observed.reads.length > 0)
        assert.ok(
          observed.reads.every(
            read => !Array.isArray(read.result) || read.result.length <= 1,
          ),
          "Multiple large history payloads crossed the driver in one fetch",
        )
        for (let index = 0; index < 3; index += 1)
          assert.equal(
            historyJson(path, saved.batchId, index).length,
            2_097_152,
          )
      })
    }))
}

test("qualified issue lookup bounds its stored ID before driver materialization", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      await run(
        store.apply(
          batch([{ op: "add", issue: a, key: "one", text: "One" }]),
          context("bounded-plan-id"),
        ),
      )
      sql(path, database => {
        database.exec("PRAGMA foreign_keys = OFF")
        database.prepare("UPDATE issue_plans SET id = ?").run("x".repeat(109))
      })
      const observed = await observeReads(
        query =>
          query.includes(
            "FROM issue_plans WHERE repository = ? COLLATE NOCASE",
          ),
        () => run(Effect.either(store.readTasks(issue(), { limit: 1 }))),
      )
      assert.ok(Either.isLeft(observed.value))
      assert.equal(observed.value.left.code, "corrupt_state")
      assert.ok(
        materializedStrings(observed.reads, "id").every(
          value => value.length <= 108,
        ),
      )
    })
  }))

test("current task snapshot bounds blockers before driver materialization", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const saved = await run(
        store.apply(
          batch([{ op: "add", issue: a, key: "one", text: "One" }]),
          context("bounded-snapshot"),
        ),
      )
      const created = saved.created[0]
      assert.ok(created)

      const envelope = 3 * 131_072
      sql(path, database =>
        database
          .prepare("UPDATE issue_plan_tasks SET blocker = ? WHERE id = ?")
          .run("x".repeat(envelope + 1), created.id),
      )
      const observed = await observeReads(
        query => query.includes("FROM issue_plan_tasks t JOIN issue_plans p"),
        () =>
          run(
            Effect.either(
              store.apply(
                batch([
                  {
                    op: "status",
                    target: existing(created.id),
                    status: "doing",
                  },
                ]),
                context("read-bounded-snapshot"),
              ),
            ),
          ),
      )
      assert.ok(Either.isLeft(observed.value))
      assert.equal(observed.value.left.code, "corrupt_state")
      assert.ok(
        materializedStrings(observed.reads, "blocker").every(
          value => value.length <= envelope,
        ),
      )
    })
  }))

test("dependency snapshot bounds stored IDs before driver materialization", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const saved = await run(
        store.apply(
          batch([{ op: "add", issue: a, key: "one", text: "One" }]),
          context("bounded-edge"),
        ),
      )
      const created = saved.created[0]
      assert.ok(created)
      sql(path, database => {
        database.exec("PRAGMA foreign_keys = OFF")
        database
          .prepare(
            "INSERT INTO issue_plan_dependencies (task_id, depends_on_id) VALUES (?, ?)",
          )
          .run(created.id, "x".repeat(109))
      })
      const observed = await observeReads(
        query =>
          query.includes("FROM issue_plan_dependencies WHERE task_id = ?"),
        () =>
          run(
            Effect.either(
              store.apply(
                batch([
                  {
                    op: "status",
                    target: existing(created.id),
                    status: "doing",
                  },
                ]),
                context("read-bounded-edge"),
              ),
            ),
          ),
      )
      assert.ok(Either.isLeft(observed.value))
      assert.equal(observed.value.left.code, "corrupt_state")
      assert.ok(
        materializedStrings(observed.reads, "depends_on_id").every(
          value => value.length <= 108,
        ),
      )
    })
  }))

test("post-write task verification bounds trigger-produced blockers and rolls back", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const envelope = 3 * 131_072
      sql(path, database =>
        database.exec(`
        CREATE TRIGGER fixture_oversized_blocker AFTER INSERT ON issue_plan_tasks
        BEGIN
          UPDATE issue_plan_tasks SET blocker = hex(zeroblob(${envelope / 2})) || 'x' WHERE id = NEW.id;
        END;
      `),
      )
      const observed = await observeReads(
        query => query.includes("FROM issue_plan_tasks WHERE id = ?"),
        () =>
          run(
            Effect.either(
              store.apply(
                batch([{ op: "add", issue: a, key: "one", text: "One" }]),
                context("bounded-post-write"),
              ),
            ),
          ),
      )
      assert.ok(Either.isLeft(observed.value))
      assert.equal(observed.value.left.code, "corrupt_state")
      assert.ok(
        materializedStrings(observed.reads, "blocker").every(
          value => value.length <= envelope,
        ),
      )
      assert.ok(
        Option.isNone(await run(store.readTasks(issue(), { limit: 1 }))),
      )
      sql(path, database => {
        for (const table of [
          "issue_plans",
          "issue_plan_tasks",
          "issue_plan_batches",
          "issue_plan_dependencies",
          "issue_plan_history",
        ]) {
          assert.equal(
            database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()
              ?.count,
            0,
          )
        }
      })
    })
  }))

test("receipt JSON is bounded before driver materialization", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const input = batch([{ op: "add", issue: a, key: "one", text: "One" }])
      const request = context("bounded-receipt-json")
      const saved = await run(store.apply(input, request))

      const envelope = 3 * 1_048_576
      writeReceiptJson(path, saved.batchId, " ".repeat(envelope + 1))
      const observed = await observeReads(
        query =>
          query.includes(
            "FROM issue_plan_batches WHERE actor_id = ? AND request_id = ?",
          ),
        () => run(Effect.either(store.apply(input, request))),
      )
      assert.ok(Either.isLeft(observed.value))
      assert.equal(observed.value.left.code, "corrupt_state")
      assert.ok(observed.reads.length > 0)
      assert.ok(
        materializedStrings(observed.reads, "result_json").every(
          value => Buffer.byteLength(value, "utf8") <= envelope,
        ),
        "Oversized receipt JSON crossed the SQLite driver boundary",
      )
    })
  }))

for (const encoding of ["UTF-8", "UTF-16le", "UTF-16be"] as const) {
  test(`receipt replay preserves accepted duplicate keys, escaped NUL and boundary padding: ${encoding}`, async () =>
    fixture(async path => {
      sql(path, database =>
        database.exec(`
        PRAGMA encoding = '${encoding}';
        CREATE TABLE fixture_encoding (value INTEGER) STRICT;
      `),
      )
      chmodSync(path, 0o600)
      await withStore(path, async store => {
        const input = batch([{ op: "add", issue: a, key: "one", text: "One" }])
        const request = context("padded-receipt")
        const saved = await run(store.apply(input, request))
        const original = receiptJson(path, saved.batchId)
        const alternate = original.replace(
          '"kind":"saved"',
          `"kind":${JSON.stringify("界\u0000🦆")},"kind":"saved"`,
        )
        assert.notEqual(alternate, original)
        assert.ok(alternate.length < 1_048_576)
        const padded = alternate + " ".repeat(1_048_576 - alternate.length)
        writeReceiptJson(path, saved.batchId, padded)
        const created = saved.created[0]
        assert.ok(created)
        await run(
          store.apply(
            batch([
              { op: "status", target: existing(created.id), status: "doing" },
            ]),
            context("after-padded-receipt"),
          ),
        )
        assert.deepEqual(await run(store.apply(input, request)), {
          ...saved,
          receipt: "replayed",
        })
        assert.equal(receiptJson(path, saved.batchId), padded)
      })
    }))
}

for (const encoding of ["ascii", "nul", "unicode"] as const) {
  test(`fingerprint mismatch stays a conflict without unbounded driver text: ${encoding}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const input = batch([{ op: "add", issue: a, key: "one", text: "One" }])
        const request = context("bounded-fingerprint")
        const saved = await run(store.apply(input, request))

        const envelope = 3 * 1_048_576
        const fingerprint =
          encoding === "unicode"
            ? "界".repeat(1_048_577)
            : (encoding === "nul" ? "x\u0000" : "") + "x".repeat(envelope + 1)
        sql(path, database =>
          database
            .prepare(
              "UPDATE issue_plan_batches SET fingerprint = ? WHERE id = ?",
            )
            .run(fingerprint, saved.batchId),
        )
        const observed = await observeReads(
          query =>
            query.includes(
              "FROM issue_plan_batches WHERE actor_id = ? AND request_id = ?",
            ),
          () => run(Effect.either(store.apply(input, request))),
        )
        assert.ok(Either.isLeft(observed.value))
        assert.equal(observed.value.left.code, "request_conflict")
        assert.ok(observed.reads.length > 0)
        assert.ok(
          materializedStrings(observed.reads).every(
            value => Buffer.byteLength(value, "utf8") <= envelope,
          ),
          "Unbounded fingerprint text crossed the SQLite driver boundary",
        )
      })
    }))
}

for (const [field, units] of [
  ["id", 36],
  ["text", 131_072],
  ["status", 9],
  ["blocker", 131_072],
] as const) {
  for (const pageKind of ["first", "next", "lookahead"] as const) {
    test(`task page bounds oversized ${field} before driver materialization: ${pageKind}`, async () =>
      fixture(async path => {
        await withStore(path, async store => {
          await run(
            store.apply(
              batch([
                { op: "add", issue: a, key: "one", text: "One" },
                { op: "add", issue: a, key: "two", text: "Two" },
              ]),
              context("page-materialization"),
            ),
          )
          const initial = await run(store.readTasks(issue(), { limit: 10 }))
          assert.ok(Option.isSome(initial))
          const first = initial.value.tasks[0]
          const second = initial.value.tasks[1]
          assert.ok(first && second)

          const target = pageKind === "first" ? first : second

          const envelope = 3 * units
          const oversized = "x".repeat(envelope + 1)
          sql(path, database => {
            if (field === "id") database.exec("PRAGMA foreign_keys = OFF")
            database.exec("PRAGMA ignore_check_constraints = ON")
            database
              .prepare(`UPDATE issue_plan_tasks SET ${field} = ? WHERE id = ?`)
              .run(oversized, target.id)
          })

          const observed = await observeReads(
            query => query.includes("FROM issue_plan_tasks WHERE plan_id = ?"),
            () =>
              run(
                Effect.either(
                  store.readTasks(issue(), {
                    limit: 1,
                    ...(pageKind === "next" ? { after: first.id } : {}),
                  }),
                ),
              ),
          )
          assert.ok(Either.isLeft(observed.value))
          assert.equal(observed.value.left.code, "corrupt_state")
          assert.ok(
            observed.reads.length > 0,
            "Production task-page query was not observed",
          )
          assert.ok(
            materializedStrings(observed.reads, field).every(
              value => Buffer.byteLength(value, "utf8") <= envelope,
            ),
            `An oversized stored ${field} crossed the SQLite driver boundary`,
          )
        })
      }))
  }
}

for (const field of ["text", "blocker"] as const) {
  test(`filtered task lookahead bounds ${field} before driver materialization`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        await run(
          store.apply(
            batch([
              { op: "add", issue: a, key: "one", text: "One" },
              { op: "add", issue: a, key: "two", text: "Two" },
            ]),
            context("filtered-materialization"),
          ),
        )
        const initial = await run(store.readTasks(issue(), { limit: 10 }))
        assert.ok(Option.isSome(initial))
        const second = initial.value.tasks[1]
        assert.ok(second)

        const envelope = 3 * 131_072
        sql(path, database => {
          database
            .prepare("UPDATE issue_plan_tasks SET blocker = 'Waiting'")
            .run()
          database.exec("PRAGMA ignore_check_constraints = ON")
          database
            .prepare(`UPDATE issue_plan_tasks SET ${field} = ? WHERE id = ?`)
            .run("x".repeat(envelope + 1), second.id)
        })

        const observed = await observeReads(
          query =>
            query.includes("THEN 'blocked' ELSE status END = ?") &&
            query.includes("ORDER BY"),
          () =>
            run(
              Effect.either(
                store.readTasks(issue(), { limit: 1 }, { status: "blocked" }),
              ),
            ),
        )

        assert.ok(Either.isLeft(observed.value))
        assert.equal(observed.value.left.code, "corrupt_state")
        assert.ok(
          observed.reads.some(
            read =>
              read.method === "all" &&
              Array.isArray(read.result) &&
              read.result.length === 2,
          ),
        )
        assert.ok(
          materializedStrings(observed.reads, field).every(
            value => Buffer.byteLength(value, "utf8") <= envelope,
          ),
        )
      })
    }))
}

const pageFilters: readonly (TaskFilter | undefined)[] = [
  undefined,
  {},
  { status: "todo" },
  { status: "blocked" },
  { status: "todo" },
  { status: "blocked" },
  { status: "todo" },
]

for (const filter of pageFilters) {
  for (const pageKind of ["first", "next"] as const) {
    test(`task page ordering remains on the source index: ${pageKind}/${JSON.stringify(filter)}`, async () =>
      fixture(async path => {
        await withStore(path, async store => {
          await run(
            store.apply(
              batch([
                { op: "add", issue: a, key: "one", text: "One" },
                { op: "add", issue: a, key: "two", text: "Two" },
                { op: "add", issue: a, key: "three", text: "Three" },
              ]),
              context("indexed-pages"),
            ),
          )
          const initial = await run(store.readTasks(issue(), { limit: 1 }))
          assert.ok(Option.isSome(initial) && initial.value.next)
          const cursor = initial.value.next
          const observed = await observeReads(
            query => query.includes("FROM issue_plan_tasks WHERE plan_id = ?"),
            () =>
              run(
                store.readTasks(
                  issue(),
                  {
                    limit: 1,
                    ...(pageKind === "next" ? { after: cursor } : {}),
                  },
                  filter,
                ),
              ),
          )
          const read = observed.reads.find(read =>
            read.query.includes("ORDER BY"),
          )
          assert.ok(read)
          const details = sql(path, database => {
            const plan = database
              .prepare(
                "SELECT id FROM issue_plans WHERE repository = ? AND issue_number = ?",
              )
              .get(a.repository, a.number)

            assert.ok(plan && typeof plan.id === "string")

            const parameters = [
              plan.id,
              ...(pageKind === "next" ? [cursor] : []),
              ...(filter?.status === undefined ? [] : [filter.status]),
              2,
            ]

            return database
              .prepare(`EXPLAIN QUERY PLAN ${read.query}`)
              .all(...parameters)
              .map(row => {
                assert.ok(typeof row.detail === "string")
                return row.detail
              })
          })
          assert.ok(
            details.some(detail => detail.includes("SEARCH issue_plan_tasks")),
            details.join("\n"),
          )
          assert.ok(
            details.every(detail => !detail.includes("TEMP B-TREE")),
            details.join("\n"),
          )
        })
      }))
  }
}

for (const encoding of ["UTF-8", "UTF-16le", "UTF-16be"] as const) {
  test(`task page preserves accepted boundary Unicode and NULL with ${encoding}`, async () =>
    fixture(async path => {
      sql(path, database =>
        database.exec(`
        PRAGMA encoding = '${encoding}';
        CREATE TABLE fixture_encoding (value INTEGER) STRICT;
      `),
      )
      chmodSync(path, 0o600)
      await withStore(path, async store => {
        const bmp = "界".repeat(131_072)
        const supplementary = "🦆".repeat(65_536)
        const saved = await run(
          store.apply(
            batch([
              { op: "add", issue: a, key: "bmp", text: bmp },
              {
                op: "add",
                issue: a,
                key: "supplementary",
                text: supplementary,
              },
            ]),
            context("unicode-page"),
          ),
        )
        const created = saved.created[0]
        assert.ok(created)
        await run(
          store.apply(
            batch([
              {
                op: "status",
                target: existing(created.id),
                status: { _tag: "blocked", reason: supplementary },
              },
            ]),
            context("unicode-blocker"),
          ),
        )

        const first = await run(store.readTasks(issue(), { limit: 1 }))
        assert.ok(Option.isSome(first))
        assert.ok(first.value.next)
        const second = await run(
          store.readTasks(issue(), {
            limit: 1,
            after: first.value.next,
          }),
        )
        assert.ok(Option.isSome(second))
        assert.equal(second.value.next, null)

        const tasks = [...first.value.tasks, ...second.value.tasks]
        assert.equal(tasks.length, 2)
        assert.equal(tasks.find(task => task.id === created.id)?.text, bmp)
        assert.deepEqual(tasks.find(task => task.id === created.id)?.status, {
          _tag: "blocked",
          reason: supplementary,
        })

        const other = tasks.find(task => task.id !== created.id)
        assert.ok(other)
        assert.equal(other.text, supplementary)
        assert.equal(other.status, "todo")
      })
    }))
}

for (const issueState of ["new", "existing"] as const) {
  test(`fresh receipt reconciliation rejects lowered revisions for a ${issueState} issue`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        const input = await (async () => {
          if (issueState === "new")
            return batch([{ op: "add", issue: a, key: "first", text: "First" }])

          const seeded = await run(
            store.apply(
              batch([{ op: "add", issue: a, key: "seed", text: "Seed" }]),
              context("seed-before-receipt-trigger"),
            ),
          )
          const created = seeded.created[0]
          assert.ok(created)

          return batch([
            { op: "status", target: existing(created.id), status: "doing" },
          ])
        })()
        const before = await run(store.readTasks(issue(), { limit: 10 }))

        const snapshot = () =>
          sql(path, database => ({
            counts: [
              "issue_plans",
              "issue_plan_tasks",
              "issue_plan_batches",
              "issue_plan_dependencies",
              "issue_plan_history",
            ].map(table =>
              database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(),
            ),
            receipts: database
              .prepare("SELECT result_json FROM issue_plan_batches ORDER BY id")
              .all(),
          }))

        const beforeRows = snapshot()
        sql(path, database =>
          database.exec(`
          CREATE TRIGGER fixture_lower_receipt AFTER INSERT ON issue_plan_batches
          BEGIN
            UPDATE issue_plan_batches SET result_json = json_set(
              NEW.result_json,
              '$.plans[0].revision', json_extract(NEW.result_json, '$.plans[0].revision') - 1,
              '$.changed[0].revision', json_extract(NEW.result_json, '$.changed[0].revision') - 1
            ) WHERE id = NEW.id;
          END;
        `),
        )

        await errorCode(
          store.apply(input, context("lowered-receipt")),
          "corrupt_state",
        )
        assert.deepEqual(
          await run(store.readTasks(issue(), { limit: 10 })),
          before,
        )
        assert.deepEqual(snapshot(), beforeRows)
        sql(path, database =>
          database.exec("DROP TRIGGER fixture_lower_receipt"),
        )

        const saved = await run(store.apply(input, context("lowered-receipt")))
        assert.equal(saved.issues[0]?.revision, issueState === "new" ? 1 : 2)

        const changed = saved.changed[0]
        assert.ok(changed)
        await run(
          store.apply(
            batch([
              { op: "status", target: existing(changed.id), status: "done" },
            ]),
            context("later-than-lowered-receipt"),
          ),
        )
        assert.deepEqual(
          await run(store.apply(input, context("lowered-receipt"))),
          { ...saved, receipt: "replayed" },
        )
      })
    }))
}

test("replaying an older receipt survives later legitimate task changes", async () =>
  fixture(async path => {
    const input = batch([{ op: "add", issue: a, key: "first", text: "First" }])
    await withStore(path, async store => {
      const saved = await run(store.apply(input, context("original")))
      const created = saved.created[0]
      assert.ok(created)
      const changed = await run(
        store.apply(
          batch([
            { op: "status", target: existing(created.id), status: "doing" },
          ]),
          context("later"),
        ),
      )
      assert.equal(changed.issues[0]?.revision, 2)

      const replayed = await run(store.apply(input, context("original")))

      assert.deepEqual(replayed, { ...saved, receipt: "replayed" })

      const page = await run(store.readTasks(issue(), { limit: 10 }))
      assert.ok(Option.isSome(page))
      assert.equal(page.value.tasks[0]?.status, "doing")
      assert.equal(page.value.revision, 2)
    })
  }))

for (const verification of ["available", "unavailable"] as const) {
  test(`lost COMMIT acknowledgement uses ${verification} fresh read-only evidence`, async t =>
    fixture(async path => {
      const input = batch([
        { op: "add", issue: a, key: "once", text: "Only once" },
      ])

      const exec = DatabaseSync.prototype.exec
      const prepare = DatabaseSync.prototype.prepare
      let armed = true
      let acknowledgementLost = false
      let original: DatabaseSync | undefined
      let recoveryReads = 0
      let createdId = ""

      await withStore(path, async store => {
        t.mock.method(
          DatabaseSync.prototype,
          "exec",
          function (this: DatabaseSync, command: string) {
            if (armed && command === "COMMIT") {
              armed = false
              original = this
              exec.call(this, command)
              acknowledgementLost = true
              throw new Error("fixture lost commit acknowledgement")
            }

            return exec.call(this, command)
          },
        )
        t.mock.method(
          DatabaseSync.prototype,
          "prepare",
          function (this: DatabaseSync, command: string) {
            if (
              acknowledgementLost &&
              command.includes(
                "FROM issue_plan_batches WHERE actor_id = ? AND request_id = ?",
              )
            ) {
              recoveryReads += 1
              assert.notEqual(this, original)
              assert.throws(
                () =>
                  exec.call(
                    this,
                    "CREATE TABLE fixture_forbidden_write (id INTEGER)",
                  ),
                /readonly/i,
              )
              if (verification === "unavailable")
                throw new Error("fixture recovery read unavailable")
            }

            return prepare.call(this, command)
          },
        )

        const result = await run(
          Effect.either(store.apply(input, context("lost-ack"))),
        )

        if (verification === "available") {
          assert.ok(Either.isRight(result))
          assert.equal(result.right.receipt, "recovered")

          const created = result.right.created[0]
          assert.ok(created)
          createdId = created.id
        } else {
          assert.ok(Either.isLeft(result))
          assert.equal(result.left.code, "unknown_completion")
          assert.ok(result.left.code === "unknown_completion")
          assert.equal(result.left.requestId, "lost-ack")
          assert.match(result.left.batchId, /^[0-9a-f-]{36}$/)
          assert.ok(Cause.isCause(result.left.cause))
        }

        assert.equal(recoveryReads, 1)
        await errorCode(store.readTasks(issue(), { limit: 10 }), "io")
      })
      acknowledgementLost = false

      await withStore(path, async store => {
        const replay = await run(store.apply(input, context("lost-ack")))

        assert.equal(replay.receipt, "replayed")
        if (verification === "available")
          assert.equal(replay.created[0]?.id, createdId)
        const page = await run(store.readTasks(issue(), { limit: 10 }))
        assert.ok(Option.isSome(page))
        assert.equal(page.value.tasks.length, 1)
      })
      sql(path, database => {
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_tasks")
            .get()?.count,
          1,
        )
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
            .get()?.count,
          1,
        )
      })
    }))
}

for (const evidence of ["missing database", "different batch"] as const) {
  test(`recovery rejects ${evidence} without replacing the original commit identity`, async t =>
    fixture(async (path, root) => {
      await withStore(path, async store => {
        const exec = DatabaseSync.prototype.exec
        let armed = true
        let originalBatchId = ""
        t.mock.method(
          DatabaseSync.prototype,
          "exec",
          function (this: DatabaseSync, command: string) {
            if (armed && command === "COMMIT") {
              armed = false
              exec.call(this, command)

              const row = this.prepare(
                "SELECT id, result_json FROM issue_plan_batches",
              ).get()
              assert.ok(
                typeof row?.id === "string" &&
                  typeof row.result_json === "string",
              )
              originalBatchId = row.id
              if (evidence === "missing database") {
                renameSync(path, join(root, "preserved.sqlite"))
              } else {
                const replacement = "30000000-0000-4000-8000-000000000999"

                const result: unknown = JSON.parse(row.result_json)
                assert.ok(
                  typeof result === "object" &&
                    result !== null &&
                    "batchId" in result,
                )
                result.batchId = replacement
                exec.call(this, "PRAGMA foreign_keys = OFF")
                this.prepare(
                  "UPDATE issue_plan_batches SET id = ?, result_json = ? WHERE id = ?",
                ).run(replacement, JSON.stringify(result), originalBatchId)
                this.prepare(
                  "UPDATE issue_plan_history SET batch_id = ? WHERE batch_id = ?",
                ).run(replacement, originalBatchId)
              }
              throw new Error(
                "fixture lost acknowledgement with unavailable evidence",
              )
            }

            return exec.call(this, command)
          },
        )
        const result = await run(
          Effect.either(
            store.apply(
              batch([{ op: "add", issue: a, key: "first", text: "One task" }]),
              context("bound-recovery"),
            ),
          ),
        )
        assert.ok(Either.isLeft(result))
        assert.ok(result.left.code === "unknown_completion")
        assert.equal(result.left.batchId, originalBatchId)
        assert.equal(result.left.requestId, "bound-recovery")
        if (evidence === "missing database")
          assert.equal(existsSync(path), false)
      })
    }))
}

test("recovery uses the captured database configuration rather than later caller mutations", async t =>
  fixture(async (path, root) => {
    const options = { databasePath: path, busyTimeoutMs: 0 }
    const store = await run(openSqliteTaskStore(options))
    options.databasePath = join(root, "unrelated.sqlite")
    options.busyTimeoutMs = 1_000_000

    const exec = DatabaseSync.prototype.exec
    let armed = true
    t.mock.method(
      DatabaseSync.prototype,
      "exec",
      function (this: DatabaseSync, command: string) {
        exec.call(this, command)
        if (armed && command === "COMMIT") {
          armed = false
          throw new Error(
            "fixture lost acknowledgement after configuration changed",
          )
        }
      },
    )
    try {
      const result = await run(
        store.apply(
          batch([
            { op: "add", issue: a, key: "first", text: "Original database" },
          ]),
          context("captured-options"),
        ),
      )

      assert.equal(result.receipt, "recovered")
      assert.equal(existsSync(options.databasePath), false)
    } finally {
      await run(store.close())
    }
  }))

test("a failed COMMIT with confirmed rollback remains a known failure and leaves the connection usable", async t =>
  fixture(async path => {
    const input = batch([{ op: "add", issue: a, key: "first", text: "First" }])
    await withStore(path, async store => {
      const exec = DatabaseSync.prototype.exec
      let armed = true
      t.mock.method(
        DatabaseSync.prototype,
        "exec",
        function (this: DatabaseSync, command: string) {
          if (armed && command === "COMMIT") {
            armed = false
            throw new Error("fixture commit rejected before execution")
          }

          return exec.call(this, command)
        },
      )

      await errorCode(store.apply(input, context("known-failure")), "io")
      assert.ok(
        Option.isNone(await run(store.readTasks(issue(), { limit: 10 }))),
      )
      const saved = await run(store.apply(input, context("known-failure")))
      assert.equal(saved.receipt, "committed")
      assert.equal(saved.created.length, 1)
    })
  }))

test("failed COMMIT and rollback without durable receipt stays unknown and never reapplies", async t =>
  fixture(async path => {
    await withStore(path, async store => {
      const exec = DatabaseSync.prototype.exec
      let phase: "commit" | "rollback" | "complete" = "commit"
      let commits = 0
      t.mock.method(
        DatabaseSync.prototype,
        "exec",
        function (this: DatabaseSync, command: string) {
          if (phase === "commit" && command === "COMMIT") {
            commits += 1
            phase = "rollback"
            throw new Error("fixture unacknowledged commit failure")
          }
          if (phase === "rollback" && command === "ROLLBACK") {
            phase = "complete"
            throw new Error("fixture failed rollback")
          }

          return exec.call(this, command)
        },
      )

      await errorCode(
        store.apply(
          batch([{ op: "add", issue: a, key: "first", text: "Not committed" }]),
          context("unknown-absent"),
        ),
        "unknown_completion",
      )
      assert.equal(commits, 1)
      await errorCode(store.readTasks(issue(), { limit: 10 }), "io")
    })
    sql(path, database => {
      assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM issue_plan_tasks").get()
          ?.count,
        0,
      )
      assert.equal(
        database
          .prepare("SELECT COUNT(*) AS count FROM issue_plan_batches")
          .get()?.count,
        0,
      )
    })
  }))

test("cancellation at successful COMMIT does not roll back durable tasks", async t =>
  fixture(async path => {
    const input = batch([
      { op: "add", issue: a, key: "first", text: "Committed once" },
    ])
    await withStore(path, async store => {
      const exec = DatabaseSync.prototype.exec
      const controller = new AbortController()
      let committed = false
      let rollbacks = 0
      t.mock.method(
        DatabaseSync.prototype,
        "exec",
        function (this: DatabaseSync, command: string) {
          if (command === "ROLLBACK" && committed) rollbacks += 1
          exec.call(this, command)
          if (command === "COMMIT" && !committed) {
            committed = true
            controller.abort()
          }
        },
      )

      await Effect.runPromiseExit(
        store.apply(input, context("cancel-at-commit")),
        { signal: controller.signal },
      )

      assert.equal(committed, true)
      assert.equal(rollbacks, 0)

      const replay = await run(store.apply(input, context("cancel-at-commit")))
      assert.equal(replay.receipt, "replayed")

      const page = await run(store.readTasks(issue(), { limit: 10 }))
      assert.ok(Option.isSome(page))
      assert.equal(page.value.tasks.length, 1)
    })
  }))

test("cancelling interruptible task work rolls back without starting COMMIT", async t =>
  fixture(async path => {
    const entered = await run(Deferred.make<void>())
    const store = await run(
      openSqliteTaskStore({
        databasePath: path,
        busyTimeoutMs: 0,
        taskTransactionBeginSignal: Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Effect.never),
        ),
      }),
    )
    const exec = DatabaseSync.prototype.exec
    let commits = 0
    let rollbacks = 0
    t.mock.method(
      DatabaseSync.prototype,
      "exec",
      function (this: DatabaseSync, command: string) {
        if (command === "COMMIT") commits += 1
        if (command === "ROLLBACK") rollbacks += 1
        return exec.call(this, command)
      },
    )
    try {
      const fiber = await run(
        Effect.forkDaemon(
          store.apply(
            batch([
              {
                op: "add",
                issue: a,
                key: "first",
                text: "Cancelled before write",
              },
            ]),
            context("cancel-work"),
          ),
        ),
      )
      await run(Deferred.await(entered))

      const result = await run(Fiber.interrupt(fiber))

      assert.ok(Exit.isFailure(result))
      assert.ok(Cause.isInterrupted(result.cause))
      assert.equal(commits, 0)
      assert.equal(rollbacks, 1)
      assert.ok(
        Option.isNone(await run(store.readTasks(issue(), { limit: 10 }))),
      )
    } finally {
      await run(store.close())
    }
  }))

test(
  "concurrent writers load current state under the same SQLite write lock",
  { timeout: 5_000 },
  async t =>
    fixture(async path => {
      const entered = await run(Deferred.make<void>())
      const release = await run(Deferred.make<void>())
      const contended = await run(Deferred.make<void>())
      const first = await run(
        openSqliteTaskStore({
          databasePath: path,
          busyTimeoutMs: 0,
          taskTransactionBeginSignal: Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          ),
        }),
      )
      const second = await run(
        openSqliteTaskStore({ databasePath: path, busyTimeoutMs: 0 }),
      )

      const exec = DatabaseSync.prototype.exec
      let busyAttempts = 0
      t.mock.method(
        DatabaseSync.prototype,
        "exec",
        function (this: DatabaseSync, ...args: Parameters<typeof exec>) {
          try {
            return exec.apply(this, args)
          } catch (error) {
            if (
              args[0] === "BEGIN IMMEDIATE" &&
              typeof error === "object" &&
              error !== null &&
              "errcode" in error &&
              error.errcode === 5
            ) {
              busyAttempts += 1
              Effect.runSync(Deferred.succeed(contended, undefined))
            }
            throw error
          }
        },
      )
      const writes: Promise<unknown>[] = []
      try {
        const firstWrite = run(
          first.apply(
            batch([
              { op: "add", issue: a, key: "first", text: "First writer" },
            ]),
            context("writer-one"),
          ),
          { signal: t.signal },
        )
        writes.push(firstWrite)
        await run(Deferred.await(entered), { signal: t.signal })

        const secondWrite = run(
          second.apply(
            batch([
              { op: "add", issue: a, key: "second", text: "Second writer" },
            ]),
            context("writer-two"),
          ),
          { signal: t.signal },
        )
        writes.push(secondWrite)
        await run(Deferred.await(contended), { signal: t.signal })
        assert.ok(
          busyAttempts > 0,
          "writer two must encounter the held native SQLite lock",
        )

        await run(Deferred.succeed(release, undefined))
        const [firstSaved, secondSaved] = await Promise.all([
          firstWrite,
          secondWrite,
        ])
        assert.equal(firstSaved.issues[0]?.revision, 1)
        assert.equal(secondSaved.issues[0]?.revision, 2)
        assert.equal(firstSaved.eventCount, 1)
        assert.equal(secondSaved.eventCount, 1)
      } finally {
        await run(Deferred.succeed(release, undefined))
        await Promise.allSettled(writes)
        await run(first.close())
        await run(second.close())
      }

      await withStore(path, async reopened => {
        const page = await run(reopened.readTasks(issue(), { limit: 10 }))
        assert.ok(Option.isSome(page))
        assert.equal(page.value.revision, 2)
        assert.deepEqual(page.value.tasks.map(task => task.text).sort(), [
          "First writer",
          "Second writer",
        ])
      })
      sql(path, database => {
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_batches")
            .get()?.count,
          2,
        )
        assert.equal(
          database
            .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
            .get()?.count,
          2,
        )
      })
    }),
)

test("a cyclic final batch is rejected without changing tasks or history", async () =>
  fixture(async path => {
    await withStore(path, async store => {
      const saved = await run(
        store.apply(
          batch([
            { op: "add", issue: a, key: "first", text: "First" },
            {
              op: "add",
              issue: b,
              key: "second",
              text: "Second",
              dependsOn: [added("first")],
            },
          ]),
          context("seed"),
        ),
      )
      const first = saved.created.find(item => item.key === "first")
      const second = saved.created.find(item => item.key === "second")
      assert.ok(first && second)
      await errorCode(
        store.apply(
          batch([
            {
              op: "edit",
              target: existing(first.id),
              dependsOn: [existing(second.id, b)],
            },
          ]),
          context("cycle"),
        ),
        "cycle",
      )
      const page = await run(store.readTasks(issue(), { limit: 10 }))
      assert.ok(Option.isSome(page))
      assert.equal(page.value.revision, 1)
    })
    sql(path, database =>
      assert.equal(
        database
          .prepare("SELECT COUNT(*) AS count FROM issue_plan_history")
          .get()?.count,
        2,
      ),
    )
  }))

test("version-two history upgrades without losing registry data, history or old receipts", async () =>
  fixture(async (path, root) => {
    const registry = makeSqliteRegistryStore(root)

    const seed = batch(
      [
        {
          op: "add",
          issue: a,
          key: "retained",
          text: "Retain original history",
        },
      ],
      [a],
    )
    const seedContext = context("version-two-seed")

    let retainedId = ""
    let priorHistory: readonly unknown[] = []
    try {
      const claimed = await run(
        registry.claim({
          agent: { id: "fixture-worker", pid: 4242 },
          project: "/fixture/project",
          role: "driver-worker",
          mode: "task",
          policyDigest: "fixture-policy-digest",
          now: 1_000,
          ttlMs: 60_000,
        }),
      )
      await withStore(path, async store => {
        const saved = await run(store.apply(seed, seedContext))
        const retained = saved.created[0]
        assert.ok(retained)
        retainedId = retained.id
      })
      restoreVersionTwoHistory(path)
      sql(path, database => {
        priorHistory = database
          .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
          .all()
      })
      await withStore(path, async store => {
        const moved = await run(
          store.apply(
            batch([
              { op: "transfer", target: existing(retainedId), toIssue: b },
            ]),
            context("after-version-two-upgrade"),
          ),
        )
        assert.equal(moved.eventCount, 1)

        const replay = await run(store.apply(seed, seedContext))
        assert.equal(replay.receipt, "replayed")
        assert.equal(replay.created[0]?.id, retainedId)

        const destination = await run(store.readTasks(issue(b), { limit: 10 }))
        assert.ok(Option.isSome(destination))
        assert.equal(destination.value.tasks[0]?.id, retainedId)
      })
      sql(path, database => {
        const history = database
          .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
          .all()
        assert.deepEqual(history.slice(0, priorHistory.length), priorHistory)
        assert.equal(history.length, priorHistory.length + 1)
        assert.equal(history.at(-1)?.kind, "transfer")
        assert.equal(
          database.prepare("SELECT version FROM issue_plan_schema").get()
            ?.version,
          4,
        )
        assert.equal(
          database.prepare("PRAGMA user_version").get()?.user_version,
          8,
        )
      })

      const snapshot = await run(registry.snapshot(1_000))

      assert.equal(snapshot.leases.length, 1)
      assert.equal(snapshot.leases[0]?.id, claimed.lease.id)
    } finally {
      registry.close()
    }
  }))

for (const foreign of [
  "CREATE INDEX fixture_history_index ON issue_plan_history (recorded_at)",
  "CREATE VIEW fixture_history_view AS SELECT task_id FROM issue_plan_history",
  "CREATE TRIGGER fixture_history_trigger AFTER INSERT ON fixture_subject BEGIN SELECT sequence FROM issue_plan_history; END",
  "CREATE TABLE fixture_history_reference (sequence INTEGER REFERENCES issue_plan_history(sequence)) STRICT; INSERT INTO fixture_history_reference SELECT sequence FROM issue_plan_history LIMIT 1",
]) {
  test(`version-two upgrade preserves foreign history objects by refusing unsafe rebuild: ${foreign.split(" ").slice(1, 3).join(" ")}`, async () =>
    fixture(async path => {
      await withStore(path, async store => {
        await run(
          store.apply(
            batch(
              [
                {
                  op: "add",
                  issue: a,
                  key: "original",
                  text: "Keep existing work",
                },
              ],
              [a],
            ),
            context("foreign-history-seed"),
          ),
        )
      })
      restoreVersionTwoHistory(path)
      let beforeSchema: readonly unknown[] = []
      let beforeHistory: readonly unknown[] = []
      sql(path, database => {
        database.exec(
          "CREATE TABLE fixture_subject (id INTEGER PRIMARY KEY) STRICT; INSERT INTO fixture_subject VALUES (1)",
        )
        database.exec(foreign)
        assert.equal(
          database.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode,
          "delete",
        )
        beforeSchema = database
          .prepare("SELECT * FROM sqlite_schema ORDER BY name")
          .all()
        beforeHistory = database
          .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
          .all()
      })
      const opened = await run(
        Effect.either(openSqliteTaskStore({ databasePath: path })),
      )

      if (Either.isRight(opened)) await run(opened.right.close())

      sql(path, database => {
        assert.deepEqual(
          database.prepare("SELECT * FROM sqlite_schema ORDER BY name").all(),
          beforeSchema,
        )
        assert.deepEqual(
          database
            .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
            .all(),
          beforeHistory,
        )
        assert.equal(
          database.prepare("SELECT id FROM fixture_subject").get()?.id,
          1,
        )
        assert.equal(
          database.prepare("SELECT version FROM issue_plan_schema").get()
            ?.version,
          2,
        )
        assert.equal(
          database.prepare("PRAGMA journal_mode").get()?.journal_mode,
          "delete",
        )
      })
      assert.ok(Either.isLeft(opened))
      assert.equal(opened.left.code, "unsupported_schema")
    }))
}

test("version-three upgrade adds qualified lookup indexing without rewriting task history", async () =>
  fixture(async path => {
    let id = ""
    let originalHistory: readonly unknown[] = []
    await withStore(path, async store => {
      const saved = await run(
        store.apply(
          batch(
            [
              {
                op: "add",
                issue: a,
                key: "retained",
                text: "Retain version-three tasks",
              },
            ],
            [a],
          ),
          context("version-three-seed"),
        ),
      )
      const task = saved.created[0]
      assert.ok(task)
      id = task.id
    })
    sql(path, database => {
      originalHistory = database
        .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
        .all()
      database.exec(
        "DROP INDEX issue_plan_issues_nocase; UPDATE issue_plan_schema SET version = 3; PRAGMA user_version = 5;",
      )
    })
    await withStore(path, async store => {
      const page = await run(store.readTasks(issue(), { limit: 10 }))
      assert.ok(Option.isSome(page))
      assert.equal(page.value.tasks[0]?.id, id)
      assert.equal(page.value.revision, 1)
    })
    sql(path, database => {
      assert.deepEqual(
        database
          .prepare("SELECT * FROM issue_plan_history ORDER BY sequence")
          .all(),
        originalHistory,
      )
      assert.ok(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name = 'issue_plan_issues_nocase'",
          )
          .get(),
      )
      assert.equal(
        database.prepare("SELECT version FROM issue_plan_schema").get()
          ?.version,
        4,
      )
      assert.equal(
        database.prepare("PRAGMA user_version").get()?.user_version,
        5,
      )
    })
  }))

test("a new schema upgrades the real version-one namespace without changing registry ownership", async () =>
  fixture(async path => {
    let retainedId = ""
    await withStore(path, async store => {
      const before = await run(
        store.apply(
          batch([
            {
              op: "add",
              issue: a,
              key: "before",
              text: "Retain through upgrade",
            },
          ]),
          context("before-upgrade"),
        ),
      )
      const retained = before.created[0]
      assert.ok(retained)
      retainedId = retained.id
    })
    sql(path, database =>
      database.exec(
        "DROP TABLE IF EXISTS issue_plan_history; DROP TABLE IF EXISTS issue_plan_dependencies; DROP TABLE IF EXISTS issue_plan_batches; DROP INDEX issue_plan_issues_nocase; UPDATE issue_plan_schema SET version = 1; PRAGMA user_version = 5;",
      ),
    )
    await withStore(path, async store => {
      const saved = await run(
        store.apply(
          batch([{ op: "add", issue: a, key: "after", text: "After upgrade" }]),
          context("upgrade"),
        ),
      )
      assert.equal(saved.created.length, 1)

      const page = await run(store.readTasks(issue(), { limit: 10 }))
      assert.ok(Option.isSome(page))
      assert.equal(page.value.tasks.length, 2)
      assert.ok(page.value.tasks.some(task => task.id === retainedId))
    })
    sql(path, database => {
      assert.equal(
        database.prepare("SELECT version FROM issue_plan_schema").get()
          ?.version,
        4,
      )
      assert.equal(
        database.prepare("PRAGMA user_version").get()?.user_version,
        5,
      )
    })
  }))
