import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { EventEmitter, once } from "node:events"
import { syncBuiltinESMExports } from "node:module"
import { homedir } from "node:os"
import { mock } from "node:test"
import { fileURLToPath } from "node:url"
import { Type } from "typebox"
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { classifierAttemptBudget } from "../lifecycle.ts"
import { tierCandidates } from "../../shared/model-tiers.ts"
import { ACTIVITY_PHASE_EVENT } from "../../shared/activity-events.ts"
import { REGISTRY_INTENT_REQUEST_EVENT } from "../../shared/registry-intent-events.ts"

const root = process.argv[2]
const scenario = process.argv[3]

assert.equal(typeof root, "string")
assert.ok(root)
assert.equal(homedir(), root)
assert.ok(
  ["aborted", "process-error", "exhausted", "cancelled", "blocked"].includes(
    scenario ?? "",
  ),
)

const candidates = tierCandidates("mid", { now: () => Date.now() })
assert.ok(candidates.length > 0)
const expectedCalls =
  scenario === "exhausted"
    ? classifierAttemptBudget(candidates.length)
    : scenario === "blocked" || scenario === "cancelled"
      ? 1
      : 2
const control = new AbortController()
const probes: unknown[] = []
const processes: { command: unknown; args: unknown; options: unknown }[] = []
const evaluationEvents = new EventEmitter()
let racing = false
const unexpected: unknown[] = []
const failures: string[] = []
let hostAborts = 0

const synchronous = mock.method(
  childProcess,
  "spawnSync",
  (command: unknown, args: unknown, options: unknown) => {
    probes.push({ command, args, options })

    if (
      command !== "git" ||
      JSON.stringify(args) !==
        JSON.stringify(["-C", root, "rev-parse", "--show-toplevel"])
    )
      unexpected.push({ command, args })

    return {
      status: 128,
      signal: null,
      stdout: "",
      stderr: "fixture is outside a repository",
      pid: 0,
      output: [],
    }
  },
)
const asynchronous = mock.method(
  childProcess,
  "spawn",
  (command: unknown, args: unknown, options: unknown) => {
    processes.push({ command, args, options })
    const ordinal = processes.length

    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      kill: () => {
        queueMicrotask(() => child.emit("close", 1))

        return true
      },
    })

    queueMicrotask(async () => {
      if (racing && ordinal === 1) {
        evaluationEvents.emit("started")
        await once(evaluationEvents, "release")
      }
      if (scenario === "cancelled")
        control.abort(new Error("Cancelled by user"))

      if (!racing && scenario === "process-error" && ordinal === 1) {
        child.emit(
          "error",
          new DOMException("This operation was aborted", "AbortError"),
        )

        return
      }

      const failed =
        scenario === "exhausted" ||
        ((scenario === "aborted" || scenario === "cancelled") && ordinal === 1)
      const message = {
        role: "assistant",
        content: failed
          ? []
          : [
              {
                type: "text",
                text: JSON.stringify({
                  ...(racing ? { met: ordinal === 1 } : {}),
                  verdict: scenario === "blocked" ? "block" : "allow",
                  reason: "classified fixture operation",
                }),
              },
            ],
        stopReason: failed ? "aborted" : "stop",
        ...(failed ? { errorMessage: "This operation was aborted" } : {}),
      }

      child.stdout.emit(
        "data",
        JSON.stringify({ type: "message_end", message }) + "\n",
      )
      child.emit("close", failed ? 1 : 0)
    })

    return child
  },
)
const errorLog = mock.method(console, "error", (message: string) => {
  failures.push(message)
})

syncBuiltinESMExports()

const hooks = new Map<
  string,
  Set<(event: unknown, ctx: ExtensionContext) => unknown>
>()
const flags = new Map<string, string | boolean | undefined>()
const events: { name: string; value: unknown }[] = []
const entries: unknown[] = []
const messages: unknown[] = []
const tools = new Set<string>()
let executions = 0

let goalCommand:
  ((args: string, ctx: ExtensionCommandContext) => Promise<void>) | undefined

const pi = {
  on: (name, callback) => {
    const callbacks = hooks.get(name) ?? new Set()
    callbacks.add(
      callback as unknown as (event: unknown, ctx: ExtensionContext) => unknown,
    )
    hooks.set(name, callbacks)

    return () => {
      callbacks.delete(
        callback as unknown as (
          event: unknown,
          ctx: ExtensionContext,
        ) => unknown,
      )
    }
  },
  events: {
    on: () => () => {},
    emit: (name: string, value: unknown) => {
      events.push({ name, value })
    },
  },
  registerFlag: (name, definition) => {
    flags.set(name, definition.default)
  },
  getFlag: name => flags.get(name),
  registerTool: definition => {
    tools.add(definition.name)
  },
  registerCommand: (name, command) => {
    if (name === "goal") goalCommand = command.handler
  },
  registerMessageRenderer: () => {},
  registerEntryRenderer: () => {},
  getActiveTools: () => [...tools],
  getSessionName: () => "Classifier fixture",
  appendEntry: (customType, data) => {
    entries.push({ customType, data })
  },
  sendMessage: (message, options) => {
    messages.push({ message, options })
  },
} satisfies Pick<
  ExtensionAPI,
  | "on"
  | "events"
  | "registerFlag"
  | "getFlag"
  | "registerTool"
  | "registerCommand"
  | "registerMessageRenderer"
  | "registerEntryRenderer"
  | "getActiveTools"
  | "getSessionName"
  | "appendEntry"
  | "sendMessage"
>
const ui = {
  setStatus: () => {},
  setWidget: () => {},
  notify: () => {},
} satisfies Pick<ExtensionContext["ui"], "setStatus" | "setWidget" | "notify">
const branch: ReturnType<ExtensionContext["sessionManager"]["getBranch"]> = [
  {
    id: "fixture-input",
    parentId: null,
    type: "message",
    timestamp: new Date(0).toISOString(),
    message: {
      role: "user",
      content: "Run the bounded fixture operation.",
      timestamp: 0,
    },
  },
] satisfies ReturnType<ExtensionContext["sessionManager"]["getBranch"]>
const session = {
  getBranch: () => branch,
  getEntries: () => branch,
  getSessionId: () => "fixture-session",
} satisfies Pick<
  ExtensionContext["sessionManager"],
  "getBranch" | "getEntries" | "getSessionId"
>
const partialUi: Partial<ExtensionContext["ui"]> = ui
const partialSession: Partial<ExtensionContext["sessionManager"]> = session
const partialContext = {
  cwd: root,
  mode: "print",
  hasUI: false,
  isIdle: () => true,
  ui: partialUi as ExtensionContext["ui"],
  sessionManager: partialSession as ExtensionContext["sessionManager"],
  signal: control.signal,
  getContextUsage: () => undefined,
  getSystemPrompt: () => "Read-only fixture operation.",
  abort: () => {
    hostAborts += 1
  },
} satisfies Partial<ExtensionContext>
const ctx = partialContext as ExtensionContext

const dispatch = async (name: string, event: unknown) => {
  const callbacks = hooks.get(name)
  assert.ok(callbacks?.size, `Actual ${name} registration`)

  const results: unknown[] = []
  for (const callback of callbacks) results.push(await callback(event, ctx))

  return results
}

try {
  const support: unknown = await import(
    new URL("../../../../test/pi-host-test-support.mjs", import.meta.url).href
  )

  assert.ok(
    typeof support === "object" &&
      support !== null &&
      "loadHostExtension" in support &&
      typeof support.loadHostExtension === "function",
  )

  const factory: unknown = await support.loadHostExtension(
    fileURLToPath(new URL("../index.ts", import.meta.url)),
  )

  assert.ok(typeof factory === "function")

  let inspectDecisions: ((args?: string) => Promise<void>) | undefined
  const commands: Pick<ExtensionAPI, "registerCommand"> = pi
  const register = commands.registerCommand
  commands.registerCommand = (name, command) => {
    if (name === "classifier-audit")
      inspectDecisions = (args = "") =>
        command.handler(args, ctx as Parameters<typeof command.handler>[1])
    register(name, command)
  }
  factory(pi)

  pi.registerTool({
    name: "fixture_action",
    label: "Fixture action",
    description: "An isolated fixture tool.",
    parameters: Type.Object({}),
    execute: async () => {
      executions += 1

      return { content: [{ type: "text", text: "fixture" }], details: {} }
    },
  })

  if (scenario === "blocked") {
    branch.push({
      id: "fixture-held-goal",
      parentId: "fixture-input",
      type: "custom",
      timestamp: new Date(0).toISOString(),
      customType: "classified-workflows.goal",
      data: {
        status: "active",
        condition: "Deliver the fix",
        startedAt: 1,
        turns: 1,
        tokens: 0,
        held: true,
      },
    })
    await dispatch("session_start", { reason: "reload" })
    await dispatch("agent_end", { messages: [] })
    await dispatch("agent_settled", {})
    assert.equal(
      processes.length,
      0,
      "a held goal must not invoke its evaluator",
    )
    assert.equal(
      messages.length,
      0,
      "a held goal must not dispatch a follow-up",
    )
    assert.ok(goalCommand)
    await goalCommand("Deliver the fix", ctx as ExtensionCommandContext)
    assert.deepEqual(
      entries.at(-1),
      {
        customType: "classified-workflows.goal",
        data: {
          status: "active",
          condition: "Deliver the fix",
          startedAt: 1,
          turns: 1,
          tokens: 0,
        },
      },
      "matching owner direction resumes the held goal without losing its identity",
    )
    assert.equal(messages.length, 1)
    assert.match(JSON.stringify(messages[0]), /"triggerTurn":true/)
    messages.length = 0
    hostAborts = 0
    probes.length = 0
  } else if (scenario === "process-error") {
    branch.push({
      type: "custom",
      customType: "classified-workflows.goal",
      timestamp: new Date(0).toISOString(),
      id: "fixture-reserved-goal",
      parentId: "fixture-input",
      data: {
        status: "active",
        condition: "Deliver the fix",
        startedAt: 1,
        turns: 1,
        tokens: 0,
        followUpReserved: true,
      },
    })
    await dispatch("session_start", { reason: "reload" })
    assert.equal(owner.ownerInput(Date.now())._tag, "Right")
    await dispatch("agent_settled", {})
    assert.equal(processes.length, 0, "reload cannot replay a settled run")
    racing = true
    await dispatch("agent_end", { messages: [] })
    const started = once(evaluationEvents, "started")
    const older = dispatch("agent_settled", {})
    await started
    await dispatch("agent_end", { messages: [] })
    const newer = dispatch("agent_settled", {})
    evaluationEvents.emit("release")
    await Promise.all([older, newer])
    assert.equal(processes.length, 2)
    assert.equal(messages.length, 1)
    assert.doesNotMatch(
      JSON.stringify(messages),
      /Goal achieved/,
      "the stale first evaluator returned met=true after the second run settled",
    )
    assert.match(JSON.stringify(messages), /Goal on hold/)
    assert.ok(goalCommand)
    await goalCommand("Deliver test/project#7", ctx as ExtensionCommandContext)
    await dispatch("agent_end", { messages: [] })
    await dispatch("agent_settled", {})
    assert.match(JSON.stringify(entries.at(-1)), /"followUpReserved":true/)
    const issue = { repository: "test/project", number: 7 }
    const id = "01a12345-6789-4abc-8123-123456789abc"
    const progress = {
      role: "toolResult",
      toolName: "task",
      toolCallId: "saved",
      isError: false,
      content: [],
      timestamp: Date.now(),
      details: {
        outcome: {
          kind: "saved",
          result: {
            kind: "saved",
            receipt: "committed",
            changed: [{ issue, id, revision: 2, fields: ["status"] }],
          },
        },
        displayTasks: [
          { issue, task: { id, text: "Publish", status: "done" } },
        ],
      },
    }
    const beforeProgress = messages.length
    for (const expected of ["Goal remains active", "Goal on hold"]) {
      await dispatch("agent_end", { messages: [progress] })
      await dispatch("agent_settled", {})
      assert.equal(
        messages
          .slice(beforeProgress)
          .filter(message =>
            JSON.stringify(message).includes('"triggerTurn":true'),
          ).length,
        1,
        "an in-scope committed task completion replenishes the exhausted follow-up budget exactly once, including after replay",
      )
      assert.ok(
        JSON.stringify(messages.at(-1)).includes(expected),
        `expected ${expected} after task receipt`,
      )
    }
    racing = false
    processes.length = 0
    messages.length = 0
    hostAborts = 0
    probes.length = 0
  }

  if (scenario === "exhausted" || scenario === "aborted") {
    const goal = {
      condition: "Deliver the fix",
      startedAt: 1,
      tokens: 0,
      turns: 1,
      status: "active",
    }
    const entry = {
      id: "initial",
      parentId: "fixture-input",
      type: "custom" as const,
      timestamp: new Date(1).toISOString(),
      customType: "classified-workflows.goal",
      data: goal,
    }
    branch.push(entry)
    await dispatch("session_start", { reason: "reload" })
    await dispatch("agent_end", { messages: [] })
    branch.push({
      ...entry,
      id: "updated",
      parentId: entry.id,
      data: {
        ...goal,
        turns: 2,
        ...(scenario === "aborted"
          ? { held: true, lastReason: "Waiting for owner" }
          : { status: "achieved", finishedAt: 2, lastReason: "Complete" }),
      },
    })
    await dispatch("agent_settled", {})
    assert.equal(processes.length, 0, "a newer durable disposition wins")
    assert.equal(messages.length, 0)
    hostAborts = 0
    probes.length = 0
  }
  const beforeEntries = structuredClone(entries)
  events.length = 0

  const results = await dispatch("tool_call", {
    type: "tool_call",
    toolCallId: "fixture-call",
    toolName: "fixture_action",
    input: {},
  })

  assert.equal(processes.length, expectedCalls)
  assert.equal(hostAborts, 0)
  assert.equal(executions, 0)
  assert.deepEqual(entries, beforeEntries)
  assert.deepEqual(messages, [])
  assert.deepEqual(
    events.map(event => event.name),
    [REGISTRY_INTENT_REQUEST_EVENT, ACTIVITY_PHASE_EVENT, ACTIVITY_PHASE_EVENT],
  )
  assert.deepEqual(
    events
      .filter(event => event.name === ACTIVITY_PHASE_EVENT)
      .map(event => event.value),
    [
      { active: true, boundary: "action", subject: "fixture_action" },
      { active: false, boundary: "action", subject: "fixture_action" },
    ],
  )
  assert.deepEqual(unexpected, [])
  assert.equal(probes.length, 2)
  assert.deepEqual(failures, [])

  for (const [index, process] of processes.entries()) {
    assert.ok(Array.isArray(process.args))
    const args = process.args
    assert.equal(
      args[args.indexOf("--model") + 1],
      candidates[Math.min(index, candidates.length - 1)],
    )
    for (const flag of [
      "--no-session",
      "--no-tools",
      "--no-extensions",
      "--no-skills",
      "--no-context-files",
    ])
      assert.ok(args.includes(flag))
  }

  const blocked = results.filter(
    (value): value is { block: true; reason: string } =>
      typeof value === "object" &&
      value !== null &&
      "block" in value &&
      value.block === true &&
      "reason" in value &&
      typeof value.reason === "string",
  )

  if (scenario === "blocked") {
    assert.equal(blocked.length, 1)
    assert.match(
      blocked[0]?.reason ?? "",
      /^Auto-classifier verdict: classified fixture operation\n\nDecision: [\da-f-]+ · action · classifier · block/,
    )
  } else if (scenario === "exhausted" || scenario === "cancelled") {
    assert.equal(blocked.length, 1)
    assert.match(
      blocked[0]?.reason ?? "",
      new RegExp(`after ${expectedCalls} attempts; last failure:`),
    )
    assert.match(
      blocked[0]?.reason ?? "",
      scenario === "cancelled"
        ? /Cancelled by user/
        : /This operation was aborted/,
    )
  } else assert.deepEqual(blocked, [])

  assert.ok(
    inspectDecisions,
    "the classifier must expose its local decision audit",
  )
  await inspectDecisions()
  const audit = JSON.stringify(messages.at(-1))
  assert.match(audit, /action/)
  assert.ok(audit.includes(`attempts: ${expectedCalls}`))
  assert.match(audit, /usage: unknown/)
  assert.doesNotMatch(
    audit,
    /classified fixture operation|Run the bounded fixture operation/,
  )
  const lastAuditContent = () => {
    const entry = messages.at(-1) as
      { message?: { content?: unknown } } | undefined
    return typeof entry?.message?.content === "string"
      ? entry.message.content
      : ""
  }
  const decisionId = lastAuditContent().split(" ", 1)[0] ?? ""
  assert.match(decisionId, /^[\da-f-]+$/)
  await inspectDecisions(decisionId)
  assert.equal(lastAuditContent().split(" ", 1)[0], decisionId)
  await inspectDecisions("unknown-decision-id")
  assert.equal(
    lastAuditContent(),
    "No matching classifier decision in this session.",
  )
  if (scenario === "process-error") {
    const firstArgs = processes[0]?.args
    const lastArgs = processes.at(-1)?.args
    assert.ok(Array.isArray(firstArgs) && Array.isArray(lastArgs))
    assert.ok(
      audit.includes(`1. ${firstArgs[firstArgs.indexOf("--model") + 1]}`),
    )
    assert.ok(
      audit.includes(
        `${processes.length}. ${lastArgs[lastArgs.indexOf("--model") + 1]}`,
      ),
    )
  }
  if (hooks.has("session_shutdown")) {
    await dispatch("session_shutdown", { reason: "reload" })
    await inspectDecisions(decisionId)
    assert.equal(
      lastAuditContent(),
      "No matching classifier decision in this session.",
    )
  }
} finally {
  if (hooks.has("session_shutdown"))
    await dispatch("session_shutdown", { reason: "reload" })

  synchronous.mock.restore()
  asynchronous.mock.restore()
  errorLog.mock.restore()
  syncBuiltinESMExports()
}

assert.deepEqual(unexpected, [])
assert.deepEqual(failures, [])
assert.equal(hostAborts, 0)
assert.equal(processes.length, expectedCalls)
assert.equal(probes.length, 2)

process.stdout.write(JSON.stringify({ calls: processes.length }))
