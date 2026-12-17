import assert from "node:assert/strict"
import test from "node:test"
import { Effect } from "effect"
import { registryListingResult, type RegistryListQuery } from "./listing.ts"
import type { Lease, RegistrySnapshot } from "./registry.ts"
import type { AgentRole } from "../shared/agent-role.ts"

const snapshot: RegistrySnapshot = {
  version: 1,
  leases: [],
}
const list = (query: RegistryListQuery, value = snapshot) =>
  Effect.runSync(registryListingResult(value, query, "me", 1000))
const text = (query: RegistryListQuery, value = snapshot) =>
  list(query, value).content[0].text

test("malformed pagination and filters fail rather than coerce or widen scope", () => {
  for (const query of [
    { limit: 0 },
    { limit: 21 },
    { limit: NaN },
    { limit: 1.5 },
    { limit: null },
    { offset: -1 },
    { offset: 0.5 },
    { offset: Infinity },
    { offset: 9999 },
    { role: " " },
    { project: null },
  ]) {
    const result = Effect.runSync(
      Effect.either(
        registryListingResult(
          snapshot,
          { action: "list", ...query } as RegistryListQuery,
          "me",
          1000,
        ),
      ),
    )
    assert.equal(result._tag, "Left", JSON.stringify(query))
  }
})

test("role filtering bounds the roster too and does not mutate its source", () => {
  const rows = Array.from({ length: 60 }, (_, index) => {
    const identity = {
      id: `agent-${String(index).padStart(3, "0")}`,
      pid: index + 1,
    }
    return {
      agent: {
        identity,
        cwd: "/project",
        label: `label-${index}`,
        heartbeatAt: 1,
        expiresAt: 10000,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
        },
      },
      lease: {
        id: `lease-${index}`,
        project: "/project",
        role: index < 45 ? "driver-worker" : "review-worker",
        owner: identity,
        mode: "operational" as const,
        status: "active" as const,
        policyDigest: "p",
        acquiredAt: 1,
        heartbeatAt: 1,
        expiresAt: 10000,
      } satisfies Lease,
    }
  })
  const value = {
    ...snapshot,
    agents: rows.map(row => row.agent),
    leases: rows.map(row => row.lease),
  }
  const before = JSON.stringify(value)
  const result = list(
    {
      action: "list",
      project: "/project",
      role: "driver-worker",
      limit: 10,
      includeSelection: true,
    },
    value,
  )
  assert.match(result.content[0].text, /agents: 10 of 45; roles: 10 of 45/)
  assert.doesNotMatch(result.content[0].text, /review-worker/)
  assert.deepEqual(JSON.parse(result.content.at(-1)!.text), {
    workerSelections: rows.slice(0, 10).map(row => ({
      kind: "unsupported-identity",
      agentId: row.agent.identity.id,
    })),
  })
  assert.equal(JSON.stringify(value), before)
})
