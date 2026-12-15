import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const pkgRoot = process.argv[2]
assert.ok(pkgRoot, "package root argument is required")
const { AgyTurnMirrorBroker } = await import(
  pathToFileURL(resolve(pkgRoot, "src/tools/agy-mirror-tools.ts")).href
)

const standardOptions = [
  { optionId: "opt-allow-once", kind: "allow_once", name: "Allow once" },
  { optionId: "opt-allow-always", kind: "allow_always", name: "Allow always" },
  { optionId: "opt-reject-once", kind: "reject_once", name: "Reject once" },
]

const shellParams = (command, overrides = {}) => ({
  sessionId: "agy-session-1",
  toolCall: {
    toolCallId: "agy-call-1",
    kind: "execute",
    title: "Run command",
    rawInput: { command, cwd: "/Users/example/project" },
    ...overrides.toolCall,
  },
  options: overrides.options ?? standardOptions,
})

test("Pi Auto shell approval bypasses select dialog on allow/deny and falls back on ask or warnings", async () => {
  const received = []
  let selectCalls = 0
  const events = {
    emit(name, payload) {
      if (name !== "pi:acp-shell-approval.v1") return
      received.push(payload)
      const cmd = payload.input?.command
      if (cmd === "git status" && !payload.hasHumanWarning) {
        payload.respond(
          Promise.resolve({
            verdict: "allow",
            reply: {
              outcome: { outcome: "selected", optionId: "opt-allow-once" },
            },
            reason: "Allowed routine command.",
          }),
        )
        return
      }
      if (cmd === "cat .env") {
        payload.respond(
          Promise.resolve({
            verdict: "deny",
            reply: {
              outcome: { outcome: "selected", optionId: "opt-reject-once" },
            },
            reason: "Blocked secret read.",
          }),
        )
        return
      }
      payload.respond(
        Promise.resolve({
          verdict: "ask",
          reply: undefined,
          reason: "Needs human approval.",
        }),
      )
    },
  }
  const broker = new AgyTurnMirrorBroker(events)
  broker.setFallbackUiContext({
    hasUI: true,
    cwd: "/Users/example/project",
    ui: {
      select: async (_title, labels) => {
        selectCalls++
        return labels[0]
      },
    },
  })

  const allowed = await broker.handlePermissionRequest(
    shellParams("git status"),
  )
  assert.deepEqual(allowed, {
    outcome: { outcome: "selected", optionId: "opt-allow-once" },
  })
  assert.equal(selectCalls, 0)
  assert.deepEqual(received[0]?.input, {
    sessionId: "agy-session-1",
    toolCallId: "agy-call-1",
    command: "git status",
    cwd: "/Users/example/project",
  })

  const denied = await broker.handlePermissionRequest(shellParams("cat .env"))
  assert.deepEqual(denied, {
    outcome: { outcome: "selected", optionId: "opt-reject-once" },
  })
  assert.equal(selectCalls, 0)

  const ambiguous = await broker.handlePermissionRequest(
    shellParams("custom-tool --mutate"),
  )
  assert.equal(selectCalls, 1)
  assert.deepEqual(ambiguous, {
    outcome: { outcome: "selected", optionId: "opt-allow-once" },
  })

  const warned = await broker.handlePermissionRequest(
    shellParams("git status", {
      options: [
        {
          optionId: "opt-allow-once",
          kind: "allow_once",
          name: "Allow once",
          _meta: {
            "agy.security.warning": {
              title: "Dangerous command",
            },
          },
        },
      ],
    }),
  )
  assert.equal(selectCalls, 2)
  assert.equal(warned.outcome.outcome, "selected")
})
