import assert from "node:assert/strict"
import test from "node:test"
import { registryOverviewText, registryWidgetLines } from "./presentation.ts"
import {
  registrySnapshotForProject,
  type RegistrySnapshot,
} from "./registry.ts"

const emptyUsage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
}

const snapshot: RegistrySnapshot = {
  version: 1,
  agents: [
    {
      identity: {
        id: "agent-a",
        pid: 42,
        model: "openai-codex/gpt-5.6-sol",
        runtimeVersions: {
          "config-generation": "2026.07.23.34",
          "questions": "2026.07.23.2",
        },
      },
      cwd: "/Users/example/.config",
      label: "dotconfig",
      usage: emptyUsage,
      heartbeatAt: 60_000,
      expiresAt: 121_000,
    },
    {
      identity: {
        id: "agent-b",
        pid: 43,
        runtimeVersions: {
          "config-generation": "2026.07.23.29",
          "classified-workflows": "2026.07.23.23",
        },
      },
      cwd: "/Users/example/code/0xgleb/example-api",
      label: "example PR reviewer",
      usage: emptyUsage,
      heartbeatAt: 60_000,
      expiresAt: 121_000,
    },
  ],
  leases: [
    {
      id: "lease-1",
      project: "/Users/example/.config",
      role: "driver-worker",
      mode: "operational",
      owner: {
        id: "agent-a",
        pid: 42,
        model: "openai-codex/gpt-5.6-sol",
        runtimeVersions: {
          "classified-workflows": "2026.07.23.2",
          "todo": "2026.07.23.2",
        },
      },
      policyDigest: "p1",
      acquiredAt: 1_000,
      heartbeatAt: 1_000,
      expiresAt: 121_000,
      status: "active",
    },
  ],
}

test("the overview separates sessions without a lease", () => {
  assert.match(
    registryOverviewText(snapshot, "agent-a", 60001),
    /Live sessions without an active role:\n◦ example PR reviewer/u,
  )
})
test("project scoping excludes unrelated agents and leases", () => {
  const scoped = registrySnapshotForProject(snapshot, "/Users/example/.config")
  assert.deepEqual(
    scoped.agents?.map(({ label }) => label),
    ["dotconfig"],
  )
  assert.deepEqual(
    scoped.leases.map(({ id }) => id),
    ["lease-1"],
  )
})

test("registry widget keeps operational ownership visible", () => {
  assert.deepEqual(registryWidgetLines(snapshot, "agent-a", 61_000), [
    "Agent registry: 1 role · /agents",
    "● .config/driver-worker · operational · active · drift 1 · ttl 60s",
  ])
})
