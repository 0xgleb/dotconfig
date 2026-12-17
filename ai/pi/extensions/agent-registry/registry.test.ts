import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { DatabaseSync } from "node:sqlite"
import { Cause, Deferred, Effect, Fiber, Option, Runtime } from "effect"
import {
  makeSqliteRegistryStore,
  type SqliteRegistryStore,
} from "./sqlite-store.ts"
import {
  reconcileSessionLease,
  RegistryError,
  registrySyncNotification,
  runRegistryEffect,
  type AgentActivity,
  type AgentIdentity,
  type Lease,
  type RegistrySnapshot,
} from "./registry.ts"
import { runtimeAgentId } from "./runtime-identity.ts"
import type { AgentTokenUsage } from "./usage.ts"

const withStores: (
  run: (
    first: SqliteRegistryStore,
    second: SqliteRegistryStore,
    root: string,
  ) => Promise<void>,
) => Promise<void> = async run => {
  const root = await mkdtemp(join(tmpdir(), "pi-agent-registry-test-"))
  const first = makeSqliteRegistryStore(root)
  const second = makeSqliteRegistryStore(root)
  try {
    await run(first, second, root)
  } finally {
    first.close()
    second.close()
    await rm(root, { recursive: true, force: true })
  }
}

const workerPath = new URL(
  "./test-fixtures/registry-worker.ts",
  import.meta.url,
).pathname

const runWorker: (root: string, agentId: string) => Promise<string> = (
  root,
  agentId,
) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [workerPath, "claim", root, agentId],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", chunk => {
      stdout += String(chunk)
    })
    child.stderr.on("data", chunk => {
      stderr += String(chunk)
    })
    child.on("error", reject)
    child.on("close", code => {
      if (code === 0) resolve(stdout.trim())
      else
        reject(
          new Error(`registry worker exited ${code}: ${stderr.slice(-1_000)}`),
        )
    })
  })

const agent: (id: string) => AgentIdentity = id => ({
  id,
  pid: id === "agent-a" ? 101 : 202,
  model: "openai-codex/gpt-5.6-sol",
})

const usage = {
  input: 100,
  output: 20,
  cacheRead: 30,
  cacheWrite: 10,
  totalTokens: 160,
} as const

test("registry Effect runner preserves typed operational failures", async () => {
  const failure = new RegistryError({
    code: "busy",
    message: "registry is busy",
  })
  await assert.rejects(runRegistryEffect(Effect.fail(failure)), error => {
    if (!Runtime.isFiberFailure(error)) return false
    const cause = error[Runtime.FiberFailureCauseId]
    return Option.getOrUndefined(Cause.failureOption(cause)) === failure
  })
})

test("registry sync failures notify once per outage and report recovery", () => {
  assert.equal(
    registrySyncNotification(false, "io: Could not read registry"),
    "Agent registry: io: Could not read registry",
  )
  assert.equal(registrySyncNotification(true, "io: disk I/O error"), undefined)
  assert.equal(registrySyncNotification(true), "Agent registry recovered.")
  assert.equal(registrySyncNotification(false), undefined)
})

test("registry uses WAL so fleet readers do not contend with ordinary writers", async () => {
  await withStores(async (store, _second, root) => {
    await Effect.runPromise(store.snapshot(0))
    const database = new DatabaseSync(join(root, "registry.sqlite"))
    try {
      const row = database.prepare("PRAGMA journal_mode").get()
      assert.equal(row?.journal_mode, "wal")
    } finally {
      database.close()
    }
  })
})

test("a live Pi registry store keeps its WAL connection open between sync operations", async () => {
  await withStores(async (store, _second, root) => {
    await Effect.runPromise(store.snapshot(0))
    assert.equal(existsSync(join(root, "registry.sqlite-wal")), true)
    assert.equal(existsSync(join(root, "registry.sqlite-shm")), true)
  })
})

test("concurrent first use retains one closeable SQLite connection", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-registry-first-use-"))
  const store = makeSqliteRegistryStore(root)
  try {
    const reads = [store.snapshot(0), store.snapshot(0)] as const
    await Effect.runPromise(Effect.all(reads, { concurrency: "unbounded" }))
    assert.equal(existsSync(join(root, "registry.sqlite-wal")), true)
    store.close()
    await new Promise(resolve => setTimeout(resolve, 0))
    assert.equal(existsSync(join(root, "registry.sqlite-wal")), false)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("current schema reads do not acquire write locks during fleet heartbeats", async () => {
  await withStores(async (store, _second, root) => {
    await Effect.runPromise(store.snapshot(0))
    const writer = new DatabaseSync(join(root, "registry.sqlite"))
    writer.exec("BEGIN IMMEDIATE")
    try {
      const snapshot = await Effect.runPromise(store.snapshot(1))
      assert.equal(snapshot.version, 1)
    } finally {
      writer.exec("ROLLBACK")
      writer.close()
    }
  })
})

test("canonical agent roles survive lease persistence", async () => {
  await withStores(async first => {
    const roles = ["manager", "driver-worker", "review-worker"] as const

    for (const role of roles) {
      await Effect.runPromise(
        first.claim({
          agent: agent("agent-a"),
          project: "/workspace/project",
          role,
          mode: "operational",
          policyDigest: "policy-a",
          now: 1_000,
          ttlMs: 10_000,
        }),
      )
    }

    const snapshot = await Effect.runPromise(first.snapshot(1_000))

    assert.deepEqual(
      snapshot.leases.map(lease => lease.role).sort(),
      [...roles].sort(),
    )
  })
})

test(`registry claim rejects unsupported agent roles without writes`, async () => {
  await withStores(async first => {
    const operation: Effect.Effect<unknown, RegistryError> = first.claim({
      agent: agent("agent-a"),
      project: "/workspace/project",
      role: "unsupported-role",
      mode: "operational",
      policyDigest: "policy-a",
      now: 1_000,
      ttlMs: 10_000,
    })
    const result = await Effect.runPromise(Effect.either(operation))

    assert.equal(result._tag, "Left")
    if (result._tag !== "Left") assert.fail("expected a typed role rejection")
    assert.equal(result.left.code, "invalid_input")

    const snapshot = await Effect.runPromise(first.snapshot(1_000))

    assert.deepEqual(snapshot.leases, [])
    assert.deepEqual(snapshot.agents ?? [], [])
  })
})

test("concurrent claims produce exactly one exclusive role owner", async () => {
  await withStores(async (first, second) => {
    const claims = await Promise.all([
      Effect.runPromise(
        first.claim({
          agent: agent("agent-a"),
          project: "/workspace/project",
          role: "review-worker",
          mode: "operational",
          policyDigest: "policy-a",
          now: 1_000,
          ttlMs: 10_000,
        }),
      ),
      Effect.runPromise(
        second.claim({
          agent: agent("agent-b"),
          project: "/workspace/project",
          role: "review-worker",
          mode: "operational",
          policyDigest: "policy-a",
          now: 1_000,
          ttlMs: 10_000,
        }),
      ),
    ])
    assert.equal(
      claims.filter(({ outcome }) => outcome === "claimed").length,
      1,
    )
    assert.equal(
      claims.filter(({ outcome }) => outcome === "already_owned").length,
      1,
    )
    const snapshot = await Effect.runPromise(first.snapshot(1_000))
    assert.equal(snapshot.leases.length, 1)
  })
})

test("separate Pi processes serialize concurrent claims", async () => {
  await withStores(async (_first, _second, root) => {
    const outputs = await Promise.all([
      runWorker(root, "process-a"),
      runWorker(root, "process-b"),
    ])
    const outcomes = outputs.map(output => JSON.parse(output).outcome).sort()
    assert.deepEqual(outcomes, ["already_owned", "claimed"])
  })
})

test("one registry connection serializes concurrent lifecycle mutations", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-registry-concurrency-"))
  const began = await Effect.runPromise(Deferred.make<void>())
  const release = await Effect.runPromise(Deferred.make<void>())
  let barrierArmed = false
  const transactionBeginSignal = Effect.suspend(() => {
    if (!barrierArmed) return Effect.void
    barrierArmed = false
    return Deferred.succeed(began, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    )
  })
  const store = makeSqliteRegistryStore(root, { transactionBeginSignal })
  try {
    await Effect.runPromise(store.snapshot(0))
    barrierArmed = true
    const first = Effect.runPromise(
      store.claim({
        project: "/workspace/project",
        role: "driver-worker",
        agent: agent("first"),
        policyDigest: "p",
        mode: "task",
        ttlMs: 5000,
        now: 1_000,
      }),
    )
    await Effect.runPromise(Deferred.await(began))
    const second = Effect.runPromise(
      store.claim({
        project: "/workspace/project",
        role: "review-worker",
        agent: agent("second"),
        policyDigest: "p",
        mode: "task",
        ttlMs: 5000,
        now: 1_001,
      }),
    )
    await Effect.runPromise(Deferred.succeed(release, undefined))
    const claims = await Promise.all([first, second])
    assert.deepEqual(
      claims.map(claim => claim.outcome),
      ["claimed", "claimed"],
    )
    const persisted = await Effect.runPromise(store.snapshot(2_000))
    assert.deepEqual(
      persisted.leases.map(request => request.id).sort(),
      claims.map(claim => claim.lease.id).sort(),
    )
  } finally {
    await Effect.runPromise(
      Deferred.succeed(release, undefined).pipe(Effect.ignore),
    )
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("rollback failure retains both typed causes and retires the connection", async t => {
  const root = await mkdtemp(join(tmpdir(), "pi-registry-rollback-failure-"))
  const originalExec = DatabaseSync.prototype.exec
  let failRollback = false
  t.mock.method(
    DatabaseSync.prototype,
    "exec",
    function (this: DatabaseSync, sql: string) {
      if (failRollback && sql === "ROLLBACK") {
        failRollback = false
        throw new Error("injected rollback failure")
      }
      return originalExec.call(this, sql)
    },
  )
  const original = new RegistryError({
    code: "invalid_input",
    message: "injected work failure",
  })
  let failWork = true
  const store = makeSqliteRegistryStore(root, {
    transactionBeginSignal: Effect.suspend(() => {
      if (!failWork) return Effect.void
      failWork = false
      failRollback = true
      return Effect.fail(original)
    }),
  })
  try {
    const exit = await Effect.runPromiseExit(
      store.claim({
        project: "/repo",
        role: "driver-worker",
        agent: agent("first"),
        mode: "task",
        policyDigest: "p",
        ttlMs: 5000,
        now: 1,
      }),
    )
    assert.equal(exit._tag, "Failure")
    if (exit._tag !== "Failure")
      assert.fail("expected typed transaction failure")
    assert.deepEqual(
      Array.from(Cause.failures(exit.cause)).map(error => error.code),
      ["invalid_input", "io"],
    )
    assert.equal(Array.from(Cause.defects(exit.cause)).length, 0)
    const next = await Effect.runPromise(
      store.claim({
        project: "/repo",
        role: "driver-worker",
        agent: agent("second"),
        mode: "task",
        policyDigest: "p",
        ttlMs: 5000,
        now: 2,
      }),
    )
    assert.equal(next.lease.owner.id, "second")
    assert.deepEqual(
      (await Effect.runPromise(store.snapshot(2))).leases.map(
        lease => lease.owner.id,
      ),
      ["second"],
    )
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("interrupting a registry transaction rolls back before releasing access", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-registry-interruption-"))
  const began = await Effect.runPromise(Deferred.make<void>())
  const release = await Effect.runPromise(Deferred.make<void>())
  let barrierArmed = false
  const transactionBeginSignal = Effect.suspend(() => {
    if (!barrierArmed) return Effect.void
    barrierArmed = false
    return Deferred.succeed(began, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    )
  })
  const store = makeSqliteRegistryStore(root, { transactionBeginSignal })
  try {
    await Effect.runPromise(store.snapshot(0))
    barrierArmed = true
    const interrupted = Effect.runFork(
      store.claim({
        project: "/workspace/project",
        role: "driver-worker",
        agent: agent("interrupted"),
        mode: "task",
        policyDigest: "p",
        ttlMs: 5000,
        now: 1_000,
      }),
    )
    await Effect.runPromise(Deferred.await(began))
    await Effect.runPromise(Fiber.interrupt(interrupted))

    const request = await Effect.runPromise(
      store.claim({
        project: "/workspace/project",
        role: "driver-worker",
        agent: agent("after"),
        mode: "task",
        policyDigest: "p",
        ttlMs: 5000,
        now: 2_000,
      }),
    )
    assert.equal(request.outcome, "claimed")
    const persisted = await Effect.runPromise(store.snapshot(2_001))
    assert.deepEqual(
      persisted.leases.map(lease => lease.owner.id),
      ["after"],
    )
  } finally {
    await Effect.runPromise(
      Deferred.succeed(release, undefined).pipe(Effect.ignore),
    )
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})

test("closing a registry store is terminal", async () => {
  await withStores(async store => {
    await Effect.runPromise(store.snapshot(0))
    store.close()
    await assert.rejects(
      Effect.runPromise(store.snapshot(1)),
      /registry store is closed/i,
    )
  })
})

test("a killed SQLite writer rolls back before another process proceeds", async () => {
  await withStores(async (store, _second, root) => {
    const child = spawn(
      process.execPath,
      [workerPath, "crash-transaction", root],
      { stdio: ["ignore", "pipe", "pipe"] },
    )
    await new Promise<void>((resolve, reject) => {
      child.on("error", reject)
      child.on("close", code =>
        reject(new Error(`crash worker exited before READY with ${code}`)),
      )
      child.stdout.on("data", chunk => {
        if (String(chunk).includes("READY")) resolve()
      })
    })
    const closed = new Promise<void>(resolve =>
      child.once("close", () => resolve()),
    )
    child.kill("SIGKILL")
    await closed
    const snapshot = await Effect.runPromise(store.snapshot(1_000))
    assert.equal(
      snapshot.leases.some(({ id }) => id === "crashed-lease"),
      false,
    )
  })
})

test("one agent holds multiple roles while a live lease cannot be stolen", async () => {
  await withStores(async store => {
    const owner = agent("agent-a")
    const first = await Effect.runPromise(
      store.claim({
        agent: owner,
        project: "/workspace/project",
        role: "driver-worker",
        mode: "task",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    const second = await Effect.runPromise(
      store.claim({
        agent: owner,
        project: "/workspace/project",
        role: "review-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    const rejected = await Effect.runPromise(
      store.claim({
        agent: agent("agent-b"),
        project: "/workspace/project",
        role: "driver-worker",
        mode: "task",
        policyDigest: "p1",
        now: 1_001,
        ttlMs: 10_000,
      }),
    )
    assert.equal(first.outcome, "claimed")
    assert.equal(second.outcome, "claimed")
    assert.equal(rejected.outcome, "already_owned")
  })
})

test("expired leases are reclaimable", async () => {
  await withStores(async store => {
    const firstClaim = await Effect.runPromise(
      store.claim({
        agent: agent("agent-a"),
        project: "/workspace/project",
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 100,
      }),
    )
    assert.equal(firstClaim.outcome, "claimed")
    const leaseA =
      firstClaim.outcome === "claimed"
        ? firstClaim.lease
        : assert.fail("missing lease")

    const secondClaim = await Effect.runPromise(
      store.claim({
        agent: agent("agent-b"),
        project: "/workspace/project",
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_101,
        ttlMs: 100,
      }),
    )
    assert.equal(secondClaim.outcome, "claimed")
    const leaseB =
      secondClaim.outcome === "claimed"
        ? secondClaim.lease
        : assert.fail("missing replacement lease")

    assert.notEqual(leaseA.id, leaseB.id)
  })
})

test("policy revision changes suspend rather than silently upgrade a lease", async () => {
  await withStores(async store => {
    const claimed = await Effect.runPromise(
      store.claim({
        agent: agent("agent-a"),
        project: "/workspace/project",
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    const lease =
      claimed.outcome === "claimed"
        ? claimed.lease
        : assert.fail("missing lease")
    const heartbeat = await Effect.runPromise(
      store.heartbeat({
        leaseId: lease.id,
        agentId: "agent-a",
        policyDigest: "p2",
        now: 1_100,
        ttlMs: 10_000,
      }),
    )
    assert.equal(heartbeat.status, "suspended")
    assert.equal(heartbeat.reason, "policy_changed")
  })
})

test("manual pause stops authorization and can resume only before expiry under the same policy", async () => {
  await withStores(async store => {
    const claimed = await Effect.runPromise(
      store.claim({
        agent: agent("agent-a"),
        project: "/workspace/project",
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 100,
      }),
    )
    const lease =
      claimed.outcome === "claimed"
        ? claimed.lease
        : assert.fail("missing lease")
    const paused = await Effect.runPromise(
      store.pause({ leaseId: lease.id, agentId: "agent-a", now: 1_010 }),
    )
    assert.equal(paused.status, "paused")
    const resumed = await Effect.runPromise(
      store.resume({
        leaseId: lease.id,
        agentId: "agent-a",
        policyDigest: "p1",
        now: 1_020,
        ttlMs: 100,
      }),
    )
    assert.equal(resumed.status, "active")
  })
})

test("operational leases remain live until explicit release", async () => {
  await withStores(async store => {
    const claimed = await Effect.runPromise(
      store.claim({
        agent: agent("agent-a"),
        project: "/workspace/project",
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    const lease =
      claimed.outcome === "claimed"
        ? claimed.lease
        : assert.fail("missing lease")
    assert.equal(
      (await Effect.runPromise(store.snapshot(2_000))).leases[0]?.status,
      "active",
    )
    await Effect.runPromise(
      store.release({ leaseId: lease.id, agentId: "agent-a", now: 2_001 }),
    )
    assert.equal(
      (await Effect.runPromise(store.snapshot(2_001))).leases.length,
      0,
    )
  })
})

test("administrative clear is atomic and preserves only the selected project tree", async () => {
  await withStores(async store => {
    const yielduck = "/workspace/dataclique/yielduck"
    await Effect.runPromise(
      store.heartbeatAgent({
        agent: agent("agent-a"),
        cwd: yielduck,
        label: "Yielduck",
        usage,
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    await Effect.runPromise(
      store.heartbeatAgent({
        agent: agent("agent-b"),
        cwd: "/workspace/config",
        label: "Config",
        usage,
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    await Effect.runPromise(
      store.claim({
        agent: agent("agent-a"),
        project: `${yielduck}/worker`,
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    await Effect.runPromise(
      store.claim({
        agent: agent("agent-b"),
        project: "/workspace/config",
        role: "manager",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )

    const cleared = await Effect.runPromise(
      store.clearExceptProject({ preservedProject: yielduck, now: 1_020 }),
    )
    assert.deepEqual(cleared, { agents: 1, leases: 1 })
    const snapshot = await Effect.runPromise(store.snapshot(1_020))
    assert.deepEqual(
      snapshot.agents?.map(({ cwd }) => cwd),
      [yielduck],
    )
    assert.deepEqual(
      snapshot.leases.map(({ project }) => project),
      [`${yielduck}/worker`],
    )
  })
})

test("administrative clear does not preserve lookalike path prefixes", async () => {
  await withStores(async store => {
    await Effect.runPromise(
      store.claim({
        project: "/workspace/yielduck-evil",
        role: "driver-worker",
        agent: agent("outside"),
        mode: "task",
        policyDigest: "p",
        ttlMs: 5000,
        now: 1_000,
      }),
    )
    await Effect.runPromise(
      store.clearExceptProject({
        preservedProject: "/workspace/yielduck",
        now: 1_001,
      }),
    )
    assert.equal(
      (await Effect.runPromise(store.snapshot(1_001))).leases.length,
      0,
    )
  })
})

test("activity projection does not weaken the store text bound", async () => {
  await withStores(async store => {
    await assert.rejects(
      Effect.runPromise(
        store.heartbeatAgent({
          agent: agent("agent-a"),
          cwd: "/workspace/project",
          label: "invalid activity",
          usage,
          activities: [
            { todoId: 1, status: "in_review", text: "x".repeat(513) },
          ],
          now: 1_000,
          ttlMs: 10_000,
        }),
      ),
      /agent activity text must contain 1-512 safe characters/,
    )
  })
})

test("every Pi session publishes ephemeral fleet presence without claiming a role", async () => {
  await withStores(async store => {
    const presence = await Effect.runPromise(
      store.heartbeatAgent({
        agent: {
          ...agent("observer-a"),
          runtimeVersions: { questions: "2026.07.23.2" },
        },
        cwd: "/workspace/review",
        label: "PR reviewer",
        usage,
        activities: [
          {
            todoId: 7,
            status: "in_progress",
            text: "Review active pull request",
          },
        ],
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    assert.equal(presence.label, "PR reviewer")
    assert.equal(presence.cwd, "/workspace/review")
    assert.deepEqual(presence.usage, usage)
    assert.deepEqual(presence.activities, [
      { todoId: 7, status: "in_progress", text: "Review active pull request" },
    ])
    const snapshot = await Effect.runPromise(store.snapshot(1_001))
    assert.equal(snapshot.agents?.length, 1)
    assert.deepEqual(snapshot.agents?.[0]?.identity.runtimeVersions, {
      questions: "2026.07.23.2",
    })
    assert.deepEqual(snapshot.agents?.[0]?.usage, usage)
    assert.deepEqual(snapshot.agents?.[0]?.activities, [
      { todoId: 7, status: "in_progress", text: "Review active pull request" },
    ])
    assert.equal(snapshot.leases.length, 0)
    assert.equal(
      (await Effect.runPromise(store.snapshot(11_001))).agents?.length,
      0,
    )
  })
})

test("two live processes resumed from one session keep distinct presence and migrate the original lease owner", async () => {
  await withStores(async store => {
    const sessionId = "shared-session"
    const firstLegacy = { id: sessionId, pid: 111 }
    const secondLegacy = { id: sessionId, pid: 222 }
    const firstRuntimeId = runtimeAgentId(sessionId, firstLegacy.pid)
    const secondRuntimeId = runtimeAgentId(sessionId, secondLegacy.pid)
    const heartbeat = async (identity: AgentIdentity, now: number) =>
      Effect.runPromise(
        store.heartbeatAgent({
          agent: identity,
          cwd: "/workspace/example",
          label: "example",
          usage,
          now,
          ttlMs: 10_000,
        }),
      )

    await heartbeat(firstLegacy, 1_000)
    const claimed = await Effect.runPromise(
      store.claim({
        agent: firstLegacy,
        project: "/workspace/example",
        role: "review-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_001,
        ttlMs: 10_000,
      }),
    )
    const lease =
      claimed.outcome === "claimed"
        ? claimed.lease
        : assert.fail("missing lease")
    await heartbeat(secondLegacy, 1_004)
    await heartbeat({ id: secondRuntimeId, pid: secondLegacy.pid }, 1_005)
    await heartbeat({ id: firstRuntimeId, pid: firstLegacy.pid }, 1_006)

    const snapshot = await Effect.runPromise(store.snapshot(1_007))
    assert.ok(snapshot.agents)
    assert.deepEqual(
      snapshot.agents.map(({ identity }) => identity.id).sort(),
      [firstRuntimeId, secondRuntimeId].sort(),
    )
    assert.equal(snapshot.leases[0]?.owner.id, firstRuntimeId)
  })
})

test("lease heartbeats publish bounded component versions for fleet diagnostics", async () => {
  await withStores(async store => {
    const claimed = await Effect.runPromise(
      store.claim({
        agent: {
          ...agent("agent-a"),
          runtimeVersions: { "classified-workflows": "2026.07.23.1" },
        },
        project: "/workspace/project",
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    const updated = await Effect.runPromise(
      store.heartbeat({
        leaseId: claimed.lease.id,
        agentId: "agent-a",
        policyDigest: "p1",
        runtimeVersions: {
          "classified-workflows": "2026.07.23.2",
          "todo": "2026.07.23.2",
        },
        now: 2_000,
        ttlMs: 10_000,
      }),
    )
    assert.deepEqual(updated.owner.runtimeVersions, {
      "classified-workflows": "2026.07.23.2",
      "todo": "2026.07.23.2",
    })
    const snapshot = await Effect.runPromise(store.snapshot(2_001))
    assert.deepEqual(
      snapshot.leases[0]?.owner.runtimeVersions,
      updated.owner.runtimeVersions,
    )
  })
})

test("expired leases are purged before capacity checks and expiration arithmetic stays safe", async () => {
  await withStores(async (store, _second, root) => {
    await Effect.runPromise(store.snapshot(0))
    const database = new DatabaseSync(join(root, "registry.sqlite"))
    const insert = database.prepare(`INSERT INTO leases (
      project, role, lease_id, mode, owner_id, owner_pid, policy_digest,
      acquired_at, heartbeat_at, expires_at, status
    ) VALUES (?, ?, ?, 'task', 'old', 1, 'p1', 0, 0, 1, 'active')`)
    database.exec("BEGIN IMMEDIATE")
    for (let index = 0; index < 1_024; index += 1) {
      insert.run(`/workspace/${index}`, "driver-worker", `lease-${index}`)
    }
    database.exec("COMMIT")
    database.close()

    const claimed = await Effect.runPromise(
      store.claim({
        agent: agent("agent-a"),
        project: "/workspace/new",
        role: "driver-worker",
        mode: "task",
        policyDigest: "p1",
        now: 2,
        ttlMs: 100,
      }),
    )
    assert.equal(claimed.outcome, "claimed")
    await assert.rejects(
      Effect.runPromise(
        store.claim({
          agent: agent("agent-b"),
          project: "/workspace/unsafe",
          role: "driver-worker",
          mode: "task",
          policyDigest: "p1",
          now: Number.MAX_SAFE_INTEGER,
          ttlMs: 1,
        }),
      ),
      /safe time range/i,
    )
  })
})

test("store construction defers filesystem failures into the Effect error channel", async () => {
  const parent = await mkdtemp(join(tmpdir(), "pi-agent-registry-bad-root-"))
  const root = join(parent, "not-a-directory")
  await writeFile(root, "occupied")
  try {
    const store = makeSqliteRegistryStore(root)
    try {
      await assert.rejects(
        Effect.runPromise(store.snapshot(0)),
        /Could not read registry/i,
      )
    } finally {
      store.close()
    }
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("rolling v3 state migrates additively to agent activities", async () => {
  await withStores(async (store, _second, root) => {
    await Effect.runPromise(store.snapshot(0))
    store.close()
    const transitional = new DatabaseSync(join(root, "registry.sqlite"))
    transitional.exec("PRAGMA user_version = 3;")
    transitional.close()

    const reopened = makeSqliteRegistryStore(root)
    try {
      await Effect.runPromise(reopened.snapshot(1))
      const compatible = new DatabaseSync(join(root, "registry.sqlite"), {
        readOnly: true,
      })
      assert.equal(
        compatible.prepare("PRAGMA user_version").get()?.user_version,
        8,
      )
      const agentColumns = compatible
        .prepare("PRAGMA table_info(agents)")
        .all()
        .map(column => column.name)
      assert.ok(agentColumns.includes("activities"))
      compatible.close()
    } finally {
      reopened.close()
    }
  })
})

test("malformed input and unknown schema versions fail closed", async () => {
  await withStores(async (store, _second, root) => {
    await assert.rejects(
      Effect.runPromise(
        store.claim({
          agent: agent("agent-a"),
          project: "/workspace/project",
          role: "../../prod",
          mode: "task",
          policyDigest: "p1",
          now: 1_000,
          ttlMs: 10_000,
        }),
      ),
      /Agent role must be manager, driver-worker, or review-worker\./,
    )
    await assert.rejects(
      Effect.runPromise(
        store.claim({
          agent: null as unknown as AgentIdentity,
          project: "/workspace/project",
          role: "driver-worker",
          mode: "task",
          policyDigest: "p1",
          now: 1_000,
          ttlMs: 10_000,
        }),
      ),
      /agent identity is malformed/i,
    )
    await assert.rejects(
      Effect.runPromise(
        store.heartbeatAgent({
          agent: agent("agent-a"),
          cwd: "/workspace/project",
          label: "agent-a",
          usage: {
            wrong: 1,
            fields: 2,
            can: 3,
            still: 4,
            pass: 5,
          } as unknown as AgentTokenUsage,
          activities: {} as unknown as readonly AgentActivity[],
          now: 1_000,
          ttlMs: 10_000,
        }),
      ),
      /token usage is malformed/i,
    )
    await Effect.runPromise(store.snapshot(1_000))
    store.close()
    const database = new DatabaseSync(join(root, "registry.sqlite"))
    database.exec("PRAGMA user_version = 99")
    database.close()
    const reopened = makeSqliteRegistryStore(root)
    try {
      await assert.rejects(
        Effect.runPromise(reopened.snapshot(1_000)),
        /schema version 99/i,
      )
    } finally {
      reopened.close()
    }
  })
})

test("SQLite adapter commits complete versioned state", async () => {
  await withStores(async (store, _second, root) => {
    await Effect.runPromise(
      store.claim({
        agent: agent("agent-a"),
        project: "/workspace/project",
        role: "driver-worker",
        mode: "operational",
        policyDigest: "p1",
        now: 1_000,
        ttlMs: 10_000,
      }),
    )
    const database = new DatabaseSync(join(root, "registry.sqlite"), {
      readOnly: true,
    })
    try {
      assert.equal(
        database.prepare("PRAGMA user_version").get()?.user_version,
        8,
      )
      assert.equal(
        database.prepare("SELECT COUNT(*) AS count FROM leases").get()?.count,
        1,
      )
    } finally {
      database.close()
    }
  })
})
