import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { setImmediate } from "node:timers/promises"
import test from "node:test"
import { Effect, Either } from "effect"
import { makeSqliteRegistryStore } from "./sqlite-store.ts"
import { runtimeAgentId } from "./runtime-identity.ts"
import type { RegistryError } from "./registry.ts"

type Store = ReturnType<typeof makeSqliteRegistryStore>

const fixture = (t: test.TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "pi-persisted-role-"))
  const databasePath = join(root, "registry.sqlite")
  const stores: Store[] = []
  const open = () => {
    const store = makeSqliteRegistryStore(root)
    stores.push(store)

    return store
  }
  const store = open()

  t.after(async () => {
    for (const instance of stores) instance.close()
    await setImmediate()
    rmSync(root, { recursive: true })
  })

  return {
    store,
    project: join(root, "project"),
    reopen: async () => {
      store.close()
      await setImmediate()

      return open()
    },
    database: <T>(use: (database: DatabaseSync) => T): T => {
      const database = new DatabaseSync(databasePath)

      try {
        return use(database)
      } finally {
        database.close()
      }
    },
  }
}

const claim = (store: Store, project: string) =>
  Effect.runPromise(
    store.claim({
      agent: { id: "persisted-role-worker", pid: process.pid },
      project,
      role: "driver-worker",
      mode: "operational",
      policyDigest: "fixture-policy",
      now: 1000,
      ttlMs: 1000,
    }),
  )

test("upgrades v7 preserving historical records and live lease ownership", async t => {
  const { store, project, database, reopen } = fixture(t)
  await claim(store, project)
  database(db =>
    db.exec(`
    PRAGMA user_version = 7;
    CREATE TABLE IF NOT EXISTS requests (request_id TEXT PRIMARY KEY, role TEXT);
    CREATE TABLE IF NOT EXISTS targeted_requests (request_id TEXT PRIMARY KEY, role TEXT);
    INSERT INTO requests VALUES ('legacy', 'driver-worker');
  `),
  )
  const upgraded = await reopen()
  const snapshot = await Effect.runPromise(upgraded.snapshot(1000))
  assert.equal(snapshot.leases[0]?.project, project)
  database(db => {
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 8)
    assert.equal(
      db.prepare("SELECT role FROM requests").get()?.role,
      "driver-worker",
    )
  })
})

const expectCorruptRole = async <T>(
  operation: Effect.Effect<T, RegistryError>,
  recordId: string,
) => {
  const result = await Effect.runPromise(Effect.either(operation))

  assert.ok(
    Either.isLeft(result),
    "unsupported persisted role must fail closed",
  )
  assert.equal(result.left._tag, "RegistryError")
  assert.equal(result.left.code, "corrupt_state")
  assert.ok(result.left.message.includes(recordId), result.left.message)
}

test("legacy schema repair rolls back when persisted role validation fails", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)

  f.database(database => {
    database.exec(`
      PRAGMA user_version = 1;
    `)
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id)
  })
  const reopened = await f.reopen()

  await expectCorruptRole(reopened.snapshot(1500), lease.id)

  f.database(database => {
    assert.equal(database.prepare("PRAGMA user_version").get()?.user_version, 1)
    assert.equal(
      database
        .prepare("SELECT role FROM leases WHERE lease_id = ?")
        .get(lease.id)?.role,
      "developer",
    )
  })
})

for (const role of ["developer", "pi-support"])
  for (const expired of [false, true])
    test(`opening rejects ${expired ? "expired" : "active"} legacy lease role ${role}`, async t => {
      const f = fixture(t)
      const { lease } = await claim(f.store, f.project)

      f.database(database =>
        database
          .prepare("UPDATE leases SET role = ? WHERE lease_id = ?")
          .run(role, lease.id),
      )
      const before = f.database(database =>
        database
          .prepare("SELECT * FROM leases WHERE lease_id = ?")
          .get(lease.id),
      )
      const reopened = await f.reopen()

      await expectCorruptRole(
        reopened.snapshot(expired ? 3000 : 1500),
        lease.id,
      )

      assert.deepEqual(
        f.database(database =>
          database
            .prepare("SELECT * FROM leases WHERE lease_id = ?")
            .get(lease.id),
        ),
        before,
      )
    })

test("a cached snapshot cannot hide an unsupported expired lease", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)

  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id),
  )

  await expectCorruptRole(f.store.snapshot(3000), lease.id)
})

test("an already-open store cannot heartbeat a lease with a legacy role", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)

  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id),
  )

  await expectCorruptRole(
    f.store.heartbeat({
      leaseId: lease.id,
      agentId: lease.owner.id,
      policyDigest: "fixture-policy",
      now: 1100,
      ttlMs: 5000,
    }),
    lease.id,
  )

  assert.equal(
    f.database(database =>
      database
        .prepare("SELECT expires_at FROM leases WHERE lease_id = ?")
        .get(lease.id),
    )?.expires_at,
    2000,
  )
})

test("an already-open store cannot resume a lease with a legacy role", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)
  await Effect.runPromise(
    f.store.pause({ leaseId: lease.id, agentId: lease.owner.id, now: 1010 }),
  )

  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id),
  )

  await expectCorruptRole(
    f.store.resume({
      leaseId: lease.id,
      agentId: lease.owner.id,
      policyDigest: "fixture-policy",
      now: 1100,
      ttlMs: 5000,
    }),
    lease.id,
  )

  assert.equal(
    f.database(database =>
      database
        .prepare("SELECT status FROM leases WHERE lease_id = ?")
        .get(lease.id),
    )?.status,
    "paused",
  )
})

test("explicit stale release repairs a paused legacy lease after reopening", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)
  f.database(database =>
    database
      .prepare(
        "UPDATE leases SET role = 'pi-support', status = 'paused' WHERE lease_id = ?",
      )
      .run(lease.id),
  )
  const reopened = await f.reopen()

  await Effect.runPromise(
    reopened.releaseStale({
      leaseId: lease.id,
      ownerId: lease.owner.id,
      project: f.project,
      role: "pi-support",
      now: 1100,
    }),
  )

  const snapshot = await Effect.runPromise(reopened.snapshot(1100))
  assert.deepEqual(snapshot.leases, [])
})

for (const mismatch of ["owner", "project", "role", "supported-role", "active"])
  test(`explicit stale release rejects ${mismatch} without deleting the lease`, async t => {
    const f = fixture(t)
    const { lease } = await claim(f.store, f.project)
    f.database(database =>
      database
        .prepare(
          "UPDATE leases SET role = 'pi-support', status = ? WHERE lease_id = ?",
        )
        .run(mismatch === "active" ? "active" : "paused", lease.id),
    )

    const result = await Effect.runPromise(
      Effect.either(
        f.store.releaseStale({
          leaseId: lease.id,
          ownerId: mismatch === "owner" ? "another-owner" : lease.owner.id,
          project:
            mismatch === "project" ? join(f.project, "other") : f.project,
          role:
            mismatch === "role"
              ? "developer"
              : mismatch === "supported-role"
                ? "driver-worker"
                : "pi-support",
          now: 1100,
        }),
      ),
    )

    assert.ok(Either.isLeft(result))
    assert.equal(
      result.left.code,
      mismatch === "supported-role" ? "invalid_input" : "stale_lease",
    )
    assert.equal(
      f.database(database =>
        database
          .prepare("SELECT COUNT(*) AS count FROM leases WHERE lease_id = ?")
          .get(lease.id),
      )?.count,
      1,
    )
  })

test("explicit stale release permits an expired historical lease", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)
  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'pi-support' WHERE lease_id = ?")
      .run(lease.id),
  )

  await Effect.runPromise(
    f.store.releaseStale({
      leaseId: lease.id,
      ownerId: lease.owner.id,
      project: f.project,
      role: "pi-support",
      now: 2001,
    }),
  )
  assert.deepEqual((await Effect.runPromise(f.store.snapshot(2001))).leases, [])
})

test("explicit stale release rolls back if other unsupported state remains", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)
  const other = await claim(f.store, join(f.project, "other"))
  f.database(database => {
    database
      .prepare(
        "UPDATE leases SET role = 'pi-support', status = 'paused' WHERE lease_id = ?",
      )
      .run(lease.id)
    database
      .prepare("UPDATE leases SET role = 'operator' WHERE lease_id = ?")
      .run(other.lease.id)
  })

  await expectCorruptRole(
    f.store.releaseStale({
      leaseId: lease.id,
      ownerId: lease.owner.id,
      project: f.project,
      role: "pi-support",
      now: 1100,
    }),
    other.lease.id,
  )
  assert.equal(
    f.database(database =>
      database.prepare("SELECT COUNT(*) AS count FROM leases").get(),
    )?.count,
    2,
  )
})

test("release cannot silently delete an unsupported cached lease", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)

  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id),
  )

  await expectCorruptRole(
    f.store.release({ leaseId: lease.id, agentId: lease.owner.id, now: 1100 }),
    lease.id,
  )

  assert.ok(
    f.database(database =>
      database
        .prepare("SELECT lease_id FROM leases WHERE lease_id = ?")
        .get(lease.id),
    ),
  )
})

test("claim cannot purge an unsupported expired lease before validation", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)

  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id),
  )

  await expectCorruptRole(
    f.store.claim({
      agent: { id: "another-role-worker", pid: process.pid },
      project: f.project,
      role: "manager",
      mode: "task",
      policyDigest: "fixture-policy",
      now: 3000,
      ttlMs: 1000,
    }),
    lease.id,
  )

  assert.ok(
    f.database(database =>
      database
        .prepare("SELECT lease_id FROM leases WHERE lease_id = ?")
        .get(lease.id),
    ),
  )
})

test("runtime identity maintenance cannot reassign an unsupported lease", async t => {
  const f = fixture(t)
  const sessionId = "restored-role-session"
  const { lease } = await Effect.runPromise(
    f.store.claim({
      agent: { id: sessionId, pid: process.pid },
      project: f.project,
      role: "driver-worker",
      mode: "operational",
      policyDigest: "fixture-policy",
      now: 1000,
      ttlMs: 1000,
    }),
  )

  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id),
  )

  await expectCorruptRole(
    f.store.heartbeatAgent({
      agent: { id: runtimeAgentId(sessionId, process.pid), pid: process.pid },
      cwd: f.project,
      label: "Fixture worker",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
      },
      now: 1100,
      ttlMs: 5000,
    }),
    lease.id,
  )

  assert.equal(
    f.database(database =>
      database
        .prepare("SELECT owner_id FROM leases WHERE lease_id = ?")
        .get(lease.id),
    )?.owner_id,
    sessionId,
  )
})

test("administrative clear cannot silently discard an unsupported role", async t => {
  const f = fixture(t)
  const { lease } = await claim(f.store, f.project)

  f.database(database =>
    database
      .prepare("UPDATE leases SET role = 'developer' WHERE lease_id = ?")
      .run(lease.id),
  )

  await expectCorruptRole(
    f.store.clearExceptProject({
      preservedProject: join(f.project, "preserved"),
      now: 1100,
    }),
    lease.id,
  )

  assert.ok(
    f.database(database =>
      database
        .prepare("SELECT lease_id FROM leases WHERE lease_id = ?")
        .get(lease.id),
    ),
  )
})
