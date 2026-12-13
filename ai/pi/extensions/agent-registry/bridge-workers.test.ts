import assert from "node:assert/strict"
import test from "node:test"
import {
  bridgeWorkerLeases,
  selectBridgeWorkerLease,
} from "./bridge-workers.ts"
import type { Lease } from "./registry.ts"

const lease = (
  role: Lease["role"],
  status: "active" | "paused",
  expiresAt: number,
): Lease => ({
  id: role,
  project: "/fixture",
  role,
  status,
  mode: "task",
  owner: { id: role, pid: 1 },
  policyDigest: "fixture",
  acquiredAt: 1,
  heartbeatAt: 1,
  expiresAt,
})

test("bridge discovery exposes only live, active worker leases", () => {
  const driver = lease("driver-worker", "active", 20)
  const manager = lease("manager", "active", 20)
  const paused = lease("review-worker", "paused", 20)
  const expired = lease("driver-worker", "active", 10)
  assert.deepEqual(
    bridgeWorkerLeases(
      [driver, manager, paused, expired],
      new Set([driver.owner.id, manager.owner.id, paused.owner.id]),
      10,
    ),
    [driver],
  )
  assert.deepEqual(bridgeWorkerLeases([driver], new Set(), 10), [])
})

test("delivery selection requires one unambiguous live lease for the exact agent", () => {
  const driver = lease("driver-worker", "active", 20)
  const review = {
    ...lease("review-worker", "active", 20),
    owner: driver.owner,
  }
  const live = new Set([driver.owner.id])

  assert.equal(
    selectBridgeWorkerLease([driver], live, driver.owner.id, 10),
    driver,
  )
  assert.equal(
    selectBridgeWorkerLease([driver], live, "other-agent", 10),
    undefined,
  )
  assert.equal(
    selectBridgeWorkerLease([driver, review], live, driver.owner.id, 10),
    undefined,
  )
})
