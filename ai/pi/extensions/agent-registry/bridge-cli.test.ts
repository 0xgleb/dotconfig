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

test("bridge discovers a live native worker", async () => {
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
      run(["agents"]).map((entry: { id: string }) => entry.id),
      [agent.id],
    )
  } finally {
    store.close()
    await rm(root, { recursive: true, force: true })
  }
})
