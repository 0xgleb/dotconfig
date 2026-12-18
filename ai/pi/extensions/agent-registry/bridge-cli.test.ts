import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { Effect } from "effect"
import { registryStateRoot } from "./paths.ts"
import { makeSqliteRegistryStore } from "./sqlite-store.ts"

const cli = fileURLToPath(
  new URL("../remote-control/bridge-cli.ts", import.meta.url),
)

test("bridge discovers and queues a labeled request for the same native worker", async () => {
  const root = await mkdtemp(`${tmpdir()}/pi-bridge-cli-`)
  const store = makeSqliteRegistryStore(registryStateRoot(root, root))
  const run = (args: string[], input?: string) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args], {
        encoding: "utf8",
        input,
        env: { HOME: root, XDG_STATE_HOME: root },
      }),
    ).result
  try {
    const agent = { id: "fixture-worker", pid: process.pid }
    const now = Date.now()
    await Effect.runPromise(
      store.heartbeatAgent({
        agent,
        cwd: root,
        label: "Fixture worker",
        now,
        ttlMs: 60_000,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
        },
      }),
    )
    const claim = await Effect.runPromise(
      store.claim({
        agent,
        project: root,
        role: "driver-worker",
        mode: "operational",
        policyDigest: "fixture",
        now,
        ttlMs: 60_000,
      }),
    )
    assert.equal(claim.outcome, "claimed")
    assert.deepEqual(
      run(["agents"]),
      [],
      "older receivers cannot drain targeted requests",
    )
    await Effect.runPromise(
      store.heartbeatAgent({
        agent: {
          ...agent,
          runtimeVersions: { "agent-registry-targeted-receipts": "1" },
        },
        cwd: root,
        label: "Fixture worker",
        now,
        ttlMs: 60_000,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
        },
      }),
    )
    assert.deepEqual(
      run(["agents"]).map((entry: { id: string }) => entry.id),
      [agent.id],
    )

    const args = [
      "send",
      "--agent",
      agent.id,
      "--requester",
      "fixture-sender",
      "--dedupe",
      "fixture-key",
    ]
    assert.throws(
      () =>
        run(
          args.map(arg => (arg === agent.id ? "missing-worker" : arg)),
          "Synthetic coordination",
        ),
      /undrainable_agent/u,
    )
    assert.throws(
      () =>
        run(
          args.map(arg => (arg === "fixture-sender" ? "owner-pane" : arg)),
          "Synthetic coordination",
        ),
      /reserved owner-ingress identity/u,
    )
    assert.deepEqual(
      (await Effect.runPromise(store.snapshot(Date.now()))).requests,
      [],
    )

    const queued = run(args, "Synthetic coordination")
    assert.equal(run(args, "Synthetic coordination").id, queued.id)
    const pending = run(["result", "--id", queued.id])
    assert.equal(pending.status, "queued")
    assert.equal(pending.targetLeaseId, claim.lease.id)
    assert.equal(pending.recipientReceivedAt, undefined)

    const received = await Effect.runPromise(
      store.receiveRequest({
        requestId: queued.id,
        leaseId: claim.lease.id,
        agentId: agent.id,
        now: Date.now(),
      }),
    )
    assert.equal(received.requesterLabel, "fixture-sender")
    assert.equal(received.recipientLeaseId, claim.lease.id)
    const result = run(["result", "--id", queued.id])
    assert.equal(result.recipientLeaseId, claim.lease.id)
    assert.equal(result.recipientAgentId, agent.id)
    assert.equal(result.recipientReceivedAt, received.recipientReceivedAt)
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
