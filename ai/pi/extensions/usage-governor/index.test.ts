import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import {
  HUMAN_TURN_EVENT,
  OWNER_INTERVENTION_QUERY_EVENT,
  OWNER_INTERVENTION_RELAY_EVENT,
} from "../shared/usage-governor-events.ts"

const fixture = async () => {
  const support: unknown = await import(
    new URL("../../../test/pi-host-test-support.mjs", import.meta.url).href
  )
  assert.ok(
    typeof support === "object" &&
      support !== null &&
      "loadHostExtension" in support &&
      typeof support.loadHostExtension === "function",
  )
  const factory: unknown = await support.loadHostExtension(
    fileURLToPath(new URL("./index.ts", import.meta.url)),
  )
  assert.ok(typeof factory === "function")

  const listeners = new Map<string, (data: unknown) => void>()
  const hooks = new Map<string, unknown>()
  const switches: string[] = []
  const appendedEntries: Array<{ type: string; data: unknown }> = []
  let currentThinking:
    "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" = "low"
  const pi = {
    setModel: async model => {
      switches.push(model.provider)
      return true
    },
    getThinkingLevel: () => currentThinking,
    setThinkingLevel: level => {
      currentThinking = level
    },
    on: (name: string, handler: unknown) => {
      hooks.set(name, handler)
      return () => {
        hooks.delete(name)
      }
    },
    events: {
      on: (name: string, listener: (data: unknown) => void) => {
        listeners.set(name, listener)
        return () => {
          listeners.delete(name)
        }
      },
      emit: () => {},
    },
    registerTool: () => {},
    registerCommand: () => {},
    appendEntry: (type: string, data?: unknown) => {
      appendedEntries.push({ type, data })
    },
  } satisfies Pick<
    ExtensionAPI,
    | "on"
    | "events"
    | "registerTool"
    | "registerCommand"
    | "appendEntry"
    | "setModel"
    | "getThinkingLevel"
    | "setThinkingLevel"
  >
  factory(pi)

  const emit = (name: string, data: unknown) => {
    const listener = listeners.get(name)
    assert.ok(listener)
    listener(data)
  }
  const model = { provider: "fixture-provider", id: "fixture-model" }
  const context = {
    model,
    thinkingLevel: "high",
    modelRegistry: { find: () => model },
    ui: { setStatus: () => {} },
  }
  const start = async (event: unknown) => {
    const handler = hooks.get("before_agent_start")
    assert.ok(typeof handler === "function")
    await handler(event, context)
  }
  const input = (text: string) => {
    const handler = hooks.get("input")
    assert.ok(typeof handler === "function")
    handler({ type: "input", source: "extension", text, images: [] }, context)
  }
  const resume = async (provider: string, previous: string) => {
    const active = { provider, id: "launch-model" }
    const data = { provider: previous, id: "previous-model", thinking: "high" }
    const ctx = {
      ...context,
      model: active,
      modelRegistry: {
        find: (name: string) => (name === previous ? data : active),
      },
      sessionManager: {
        getBranch: () => [
          {
            type: "custom",
            customType: "usage-governor.preferred-model",
            data,
          },
        ],
      },
      ui: { ...context.ui, setWidget: () => {} },
    }
    for (const type of [
      "session_start",
      "before_agent_start",
      "before_provider_request",
    ]) {
      const handler = hooks.get(type)
      assert.ok(typeof handler === "function")
      await handler(
        { type, reason: "startup", prompt: "resume", payload: {} },
        ctx,
      )
    }
    return switches
  }
  const sessionStart = async (ctx: unknown) => {
    const handler = hooks.get("session_start")
    assert.ok(typeof handler === "function")
    await handler({}, ctx)
  }
  const setThinking = (
    level: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max",
  ) => {
    currentThinking = level
  }
  return Object.assign(emit, {
    start,
    input,
    resume,
    sessionStart,
    appendedEntries,
    getThinking: () => currentThinking,
    setThinking,
  })
}

test("resuming with Antigravity keeps the launch provider through the first request", async () => {
  const governor = await fixture()
  assert.deepEqual(await governor.resume("antigravity", "openai-codex"), [])
  assert.deepEqual(governor.appendedEntries, [])
})

const nextTick = () => new Promise<void>(resolve => setImmediate(resolve))

const promptState = {
  systemPrompt: "",
  systemPromptOptions: {
    selectedTools: [],
    hiddenTools: [],
    toolSnippets: {},
    toolGuidelines: {},
    promptGuidelines: [],
    appendSystemPrompt: "",
    sections: {},
    contextFiles: [],
    skills: [],
  },
}

test("owner-intervention queries ignore malformed reporters at the real extension boundary", async () => {
  const emit = await fixture()
  for (const data of [undefined, null, 1, "query", [], {}, { report: 1 }]) {
    assert.doesNotThrow(() => emit(OWNER_INTERVENTION_QUERY_EVENT, data))
  }
})

test("owner-intervention queries report an absent human interaction while idle", async () => {
  const emit = await fixture()
  const reports: (number | undefined)[] = []
  emit(OWNER_INTERVENTION_QUERY_EVENT, {
    report: (at: number | undefined) => {
      reports.push(at)
    },
  })
  assert.deepEqual(reports, [undefined])
})

test("malformed owner-intervention relays cannot send a control-plane request", async t => {
  const requests: unknown[] = []
  t.mock.method(
    globalThis,
    "fetch",
    async (_input: unknown, init?: RequestInit) => {
      requests.push(init?.body)
      return new Response(null, { status: 200 })
    },
  )
  const emit = await fixture()
  const valid = {
    targetAgentId: "fixture-agent",
    targetCwd: "/fixture/target",
    ownerInteractionAt: 1000,
  }
  for (const data of [
    undefined,
    null,
    [],
    {},
    { ...valid, targetAgentId: 1 },
    { ...valid, targetCwd: null },
    { ...valid, ownerInteractionAt: "1000" },
    { ...valid, ownerInteractionAt: Number.NaN },
    { ...valid, ownerInteractionAt: -1 },
  ])
    emit(OWNER_INTERVENTION_RELAY_EVENT, data)
  await nextTick()
  assert.deepEqual(requests, [])
})

test("valid owner-intervention relays forward only the supported fields", async t => {
  const requests: unknown[] = []
  t.mock.method(
    globalThis,
    "fetch",
    async (_input: unknown, init?: RequestInit) => {
      assert.equal(typeof init?.body, "string")
      requests.push(JSON.parse(String(init?.body)))
      return new Response(null, { status: 200 })
    },
  )
  const emit = await fixture()
  const relay = {
    targetAgentId: "fixture-agent",
    targetCwd: "/fixture/target",
    ownerInteractionAt: 1000,
  }
  emit(OWNER_INTERVENTION_RELAY_EVENT, {
    ...relay,
    unrelated: "untrusted-extra",
  })
  await nextTick()
  assert.deepEqual(requests, [relay])
})

test("legacy and current user-start hooks correlate the actual human turn", async t => {
  t.mock.method(Date, "now", () => 1000)
  const emit = await fixture()
  const prompt = "human fixture turn"
  const current = {
    type: "before_agent_start",
    messageType: "user",
    prompt,
    ...promptState,
  }
  for (const event of [
    { type: "before_agent_start", prompt, systemPrompt: "" },
    current,
  ]) {
    emit(HUMAN_TURN_EVENT, prompt)
    emit.input(prompt)
    await emit.start(event)
    const reports: (number | undefined)[] = []
    emit(OWNER_INTERVENTION_QUERY_EVENT, {
      report: (at: number | undefined) => {
        reports.push(at)
      },
    })
    assert.deepEqual(reports, [1000])
  }
})

test("custom-start hooks cannot impersonate or consume a pending human turn", async t => {
  t.mock.method(Date, "now", () => 1000)
  const emit = await fixture()
  const prompt = "pending human fixture"
  emit(HUMAN_TURN_EVENT, prompt)
  emit.input(prompt)
  const custom = {
    type: "before_agent_start",
    messageType: "custom",
    ...promptState,
    message: { customType: "fixture.wake", content: "fixture", display: false },
  }
  await emit.start(custom)
  const reports: (number | undefined)[] = []
  const query = {
    report: (at: number | undefined) => {
      reports.push(at)
    },
  }
  emit(OWNER_INTERVENTION_QUERY_EVENT, query)
  await emit.start({ type: "before_agent_start", prompt, systemPrompt: "" })
  emit(OWNER_INTERVENTION_QUERY_EVENT, query)
  assert.deepEqual(reports, [undefined, 1000])
})

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")

test("turn origin never demotes the session-selected driver model", () => {
  assert.match(source, /before_agent_start/)
  assert.doesNotMatch(source, /AUTONOMOUS_MODEL/)
  assert.doesNotMatch(source, /auto→terra/)
  assert.match(source, /restorePreferredModel/)
  assert.match(
    source,
    /activeTurnLane = turn\.lane[\s\S]*?awaitPreferredModel\(ctx\)/,
  )
})

test("workflow fan-out admission is bypassed while throttling is disabled", () => {
  assert.match(
    source,
    /const throttlingMode = \(\): "disabled" \| "enabled" => "disabled"/,
  )
  assert.match(source, /pi\.on\("tool_call"/)
  assert.match(
    source,
    /if \(throttlingMode\(\) === "disabled" \|\| event\.toolName !== "workflow"\) return/,
  )
  assert.match(source, /kind: "workflow",\s*requestedTokens/)
  assert.match(source, /event\.input\.tokenBudget = admission\.grantedTokens/)
  assert.match(source, /awaitWorkflowAdmission/)
  assert.doesNotMatch(source, /Workflow blocked: OpenAI allowance pacing/)
  assert.doesNotMatch(source, /Workflow blocked: usage control is unavailable/)
})

test("provider pacing is bypassed while throttling is disabled", () => {
  assert.match(source, /pi\.on\("before_provider_request"/)
  assert.match(source, /awaitProviderCallReservation/)
  assert.match(
    source,
    /if \(throttlingMode\(\) === "enabled"\)[\s\S]*?await awaitProviderCallReservation\(ctx\)/,
  )
  assert.doesNotMatch(source, /ctx\.abort\(\)/)
  assert.doesNotMatch(source, /return \{ action: "handled" \}/)
})

test("disabled throttling does not start or render the throttle HUD", () => {
  assert.match(source, /controlPlaneUsageControlUrl/)
  assert.match(source, /ThrottleHudComponent/)
  assert.match(source, /pi\.registerCommand\("throttle"/)
  assert.match(
    source,
    /if \(throttlingMode\(\) === "disabled"\) {[\s\S]*?"Throttling is disabled"/,
  )
  assert.match(
    source,
    /session_start[\s\S]*?if \(throttlingMode\(\) === "disabled"\) {[\s\S]*?setWidget\("usage-throttle", undefined\)[\s\S]*?return/,
  )
})

test("in-flight throttle refreshes cannot touch stale UI after reload", () => {
  const refresh = source.indexOf("const refreshThrottle")
  const awaitResult = source.indexOf("await Effect.runPromise", refresh)
  const epochCheck = source.indexOf(
    "if (lifecycleEpoch !== throttleLifecycleEpoch) return",
    awaitResult,
  )
  const uiAccess = source.indexOf("ctx.ui.setStatus", awaitResult)
  assert.ok(refresh >= 0 && awaitResult > refresh)
  assert.ok(epochCheck > awaitResult && uiAccess > epochCheck)
  assert.match(
    source,
    /session_shutdown[\s\S]*?throttleLifecycleEpoch \+= 1[\s\S]*?clearInterval\(throttleTimer\)/,
  )
})

test("owner intervention follows successful delegation to the target agent", () => {
  assert.match(source, /OWNER_INTERVENTION_QUERY_EVENT/)
  assert.match(source, /OWNER_INTERVENTION_RELAY_EVENT/)
  assert.match(source, /recordRelayedOwnerIntervention/)
  assert.match(source, /ctx\.sessionManager\.getSessionId\(\)/)
  assert.match(source, /event\.source !== "extension"/)
})

// The per-turn token-budget assertions against home.nix live in dotconfig's
// copy of this test (verified present there with the same assertions),
// because host configuration is dotconfig ownership under the source split.
// Metagenda's tree has no home.nix: the drift-era relative path resolved
// outside this repository and failed with ENOENT, so no coverage is lost.

test("all turns restore the session-selected subscription model without claiming throttling", () => {
  assert.match(source, /HUMAN_TURN_EVENT/)
  assert.match(source, /RESPONSIVE_AUTONOMOUS_TURN_EVENT/)
  assert.match(
    source,
    /activeTurnLane = turn\.lane[\s\S]*?awaitPreferredModel\(ctx\)/,
  )
  assert.match(source, /"usage:unthrottled"/)
  assert.doesNotMatch(source, /usage:provider-budgeted/)
  assert.match(
    source,
    /restorePreferredModel[\s\S]*?switchModel\(preferred, preferredModel\.thinking \?\? "high"\)/,
  )
  assert.match(source, /pi\.appendEntry\(STATE_ENTRY, selected\)/)
})

test("gemini-4-neon defaults to medium thinking and preserves manual thinking across reload", async () => {
  const governor = await fixture()

  // Fresh gemini-4-neon on any provider defaults to medium.
  await governor.sessionStart({
    model: { provider: "google-ai-ultra", id: "gemini-4-neon" },
    thinkingLevel: "low",
    modelRegistry: { find: () => undefined },
    sessionManager: { getBranch: () => [] },
    ui: { setStatus: () => {}, setWidget: () => {} },
  })
  assert.equal(governor.getThinking(), "medium")

  // Reloading non-Antigravity gemini-4-neon preserves a saved manual thinking level.
  governor.setThinking("low")
  await governor.sessionStart({
    model: { provider: "google-ai-ultra", id: "gemini-4-neon" },
    thinkingLevel: "low",
    modelRegistry: { find: () => undefined },
    sessionManager: {
      getBranch: () => [
        {
          type: "custom",
          customType: "usage-governor.preferred-model",
          data: {
            provider: "google-ai-ultra",
            id: "gemini-4-neon",
            thinking: "high",
          },
        },
      ],
    },
    ui: { setStatus: () => {}, setWidget: () => {} },
  })
  assert.equal(governor.getThinking(), "high")

  // Legacy persisted gemini-4-neon without thinking defaults to medium on reload.
  governor.setThinking("low")
  await governor.sessionStart({
    model: { provider: "google-ai-ultra", id: "gemini-4-neon" },
    thinkingLevel: "low",
    modelRegistry: { find: () => undefined },
    sessionManager: {
      getBranch: () => [
        {
          type: "custom",
          customType: "usage-governor.preferred-model",
          data: {
            provider: "google-ai-ultra",
            id: "gemini-4-neon",
          },
        },
      ],
    },
    ui: { setStatus: () => {}, setWidget: () => {} },
  })
  assert.equal(governor.getThinking(), "medium")

  // Resuming antigravity/gemini-4-neon over another provider's saved high thinking
  // defaults to medium without overwriting the persisted native preference.
  const entryCountBeforeAgy = governor.appendedEntries.length
  governor.setThinking("low")
  await governor.sessionStart({
    model: { provider: "antigravity", id: "gemini-4-neon" },
    thinkingLevel: "low",
    modelRegistry: { find: () => undefined },
    sessionManager: {
      getBranch: () => [
        {
          type: "custom",
          customType: "usage-governor.preferred-model",
          data: {
            provider: "openai-codex",
            id: "gpt-6.2-sol",
            thinking: "high",
          },
        },
      ],
    },
    ui: { setStatus: () => {}, setWidget: () => {} },
  })
  assert.equal(governor.getThinking(), "medium")
  assert.equal(governor.appendedEntries.length, entryCountBeforeAgy)

  // Reloading antigravity/gemini-4-neon preserves a saved manual thinking level.
  governor.setThinking("low")
  await governor.sessionStart({
    model: { provider: "antigravity", id: "gemini-4-neon" },
    thinkingLevel: "low",
    modelRegistry: { find: () => undefined },
    sessionManager: {
      getBranch: () => [
        {
          type: "custom",
          customType: "usage-governor.preferred-model",
          data: {
            provider: "antigravity",
            id: "gemini-4-neon",
            thinking: "high",
          },
        },
      ],
    },
    ui: { setStatus: () => {}, setWidget: () => {} },
  })
  assert.equal(governor.getThinking(), "high")
})
