import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const load = name =>
  import(pathToFileURL(resolve(process.argv[2], `dist/lib/${name}.js`)).href)
const commands = await load("commands")
const polling = await load("lifecycle")
const delivery = await load("delivery")
const bindings = await load("bindings")
const { createTelegramThreadAwarePollingPorts } = await load("polling")

test("automatic topic titles identify directories and retain custom names", async () => {
  const { resolveTelegramThreadDisplayMode } = await load("config")
  const {
    resolveTelegramWorkspaceDisplayNames,
    resolveTelegramInitialWorkspaceDisplayName,
  } = await load("thread-display")
  const bindings = [
    { bindingKey: "manager", cwd: "/demo/workspaces/manager", slot: "A" },
    { bindingKey: "config", cwd: "/demo/.config", slot: "B" },
    {
      bindingKey: "custom",
      cwd: "/demo/example",
      slot: "C",
      manualThreadName: "Review",
    },
  ]
  const mode = resolveTelegramThreadDisplayMode({})
  assert.deepEqual(
    [...resolveTelegramWorkspaceDisplayNames(bindings, mode).values()],
    ["Manager", "Config", "Review"],
  )
  assert.equal(
    resolveTelegramInitialWorkspaceDisplayName({
      bindings,
      binding: { bindingKey: "project", cwd: "/demo/api-tools", slot: "D" },
      mode,
    }),
    "Api Tools",
  )
  assert.equal(
    resolveTelegramThreadDisplayMode({
      threads: { displayMode: "directory-snake" },
    }),
    "directory-snake",
  )
})

test("automatic leader startup cannot allocate over a retained session binding", async () => {
  const { ensureTelegramLeaderThreadBinding } = await load("sync")
  for (const remembered of [true, false]) {
    const claims = []
    const calls = []
    await assert.rejects(
      ensureTelegramLeaderThreadBinding({
        instanceId: "123:100",
        cwd: "/project",
        sessionId: "retained",
        topicTargetStore: {
          async load() {},
          getByProfileKey: () => undefined,
          hasWorkspaceBinding: (cwd, session) =>
            remembered && cwd === "/project" && session === "retained",
          claimWorkspaceIdentity: (_cwd, _id, _previous, options) => {
            claims.push(options.existingBindingOnly === true)
          },
        },
        callApi: async method => calls.push(method),
      }),
      /identity is already claimed/,
    )
    assert.deepEqual(claims, [remembered])
    assert.deepEqual(calls, [])
  }
})

test("automatic follower startup restores a remembered session without fresh provisioning", async () => {
  const ctx = { cwd: "/project", sessionId: "same-session" }
  for (const [remembered, manual, restoreOk, expected] of [
    [true, false, true, ["restore"]],
    [true, false, false, ["restore", "register"]],
    [false, false, false, ["register"]],
    [true, true, false, ["recover"]],
  ]) {
    const calls = []
    const ports = createTelegramThreadAwarePollingPorts({
      topicTargetStore: {
        load() {},
        getBotState: () => ({ threadMode: "enabled" }),
      },
      hasRememberedWorkspaceBinding: current => current === ctx && remembered,
      async registerFollowerWithLeader(current, owner, options) {
        assert.equal(current, ctx)
        assert.equal(owner, "leader")
        options.assertAuthority()
        if (options.restoreWorkspace) {
          assert.equal(options.connectionReadiness, undefined)
          calls.push("restore")
          return restoreOk
        }
        calls.push(options.recoverConnection ? "recover" : "register")
        return false
      },
    })
    assert.equal(
      await ports.registerFollowerWithOwner(ctx, "leader", {
        ...(manual ? { recoverConnection: true } : {}),
        readiness: { remainingMs: () => 5000, wait: async () => true },
      }),
      restoreOk,
    )
    assert.deepEqual(calls, expected)
  }
})

test("startup identifies the public bot and topic mode without logging the API response", async () => {
  for (const [username, enabled, expected] of [
    ["Test_pi_bot", false, "Test_pi_bot"],
    ["Test_pi_bot", true, "Test_pi_bot"],
    ["invalid:private", undefined, undefined],
  ]) {
    const events = []
    const calls = []
    const ports = createTelegramThreadAwarePollingPorts({
      callApi: async method => {
        calls.push(method)
        return { username, has_topics_enabled: enabled, first_name: "private" }
      },
      topicTargetStore: {
        load() {},
        persist() {},
        getBotState: () => ({}),
        setBotState() {},
      },
      recordEvent: (...args) => events.push(args),
      setTopicModeUnavailable() {},
      isBusRuntimeEnabled: () => enabled === true,
      setPollingStartedWithTelegramBus() {},
      setForceFreshLeaderThreadOnNextStart() {},
      startBusLeaderPolling() {},
      startLeaderHealth() {},
      startClassicPolling() {},
    })
    await ports.startPolling({})
    assert.deepEqual(calls, ["getMe"])
    assert.deepEqual(events[0]?.[2], {
      phase: "startup-bot-capability",
      ...(expected ? { botUsername: expected } : {}),
      topics: enabled === undefined ? "unknown" : enabled,
    })
    assert.doesNotMatch(JSON.stringify(events), /private/)
  }
})

test("only the paired leader enables topics for zeroxglebot and verifies the same bot", async () => {
  const bot = {
    id: 17,
    username: "zeroxglebot",
    is_bot: true,
    has_topics_enabled: false,
  }
  for (const [initial, leader, paired, verified, expectedCalls, bus] of [
    [bot, true, true, 17, 3, true],
    [bot, true, true, 18, 3, false],
    [bot, false, true, 17, 1, false],
    [bot, true, false, 17, 1, false],
    [{ ...bot, username: "otherbot" }, true, true, 17, 1, false],
    [{ ...bot, has_topics_enabled: true }, true, true, 17, 1, true],
    [{ ...bot, has_topics_enabled: null }, true, true, 17, 1, false],
  ]) {
    const calls = []
    let enabled = false
    let started = false
    const ports = createTelegramThreadAwarePollingPorts({
      ownsLock: () => leader,
      getAllowedUserId: () => (paired ? 42 : undefined),
      callApi: async (method, body) => {
        calls.push([method, body])
        if (method === "setMySettings") return true
        return calls.length === 1
          ? initial
          : { ...bot, id: verified, has_topics_enabled: true }
      },
      topicTargetStore: {
        load() {},
        persist() {},
        getBotState: () => ({}),
        setBotState() {},
      },
      recordEvent() {},
      setTopicModeUnavailable(value) {
        enabled = !value
      },
      isBusRuntimeEnabled: () => enabled,
      setPollingStartedWithTelegramBus() {},
      setForceFreshLeaderThreadOnNextStart() {},
      startBusLeaderPolling() {
        started = true
      },
      startLeaderHealth() {},
      startClassicPolling() {},
    })
    await ports.startPolling({})
    assert.deepEqual(
      calls,
      [
        ["getMe", {}],
        ["setMySettings", { has_topics_enabled: true }],
        ["getMe", {}],
      ].slice(0, expectedCalls),
    )
    assert.equal(started, bus)
  }
})

for (const outcome of ["success", "failure", "cancelled"]) {
  test(`automatic ${outcome} updates local observers without publishing`, async () => {
    const hooks = new Map()
    const state = []
    const activity = []
    const published = []
    const target = { chatId: 42, threadId: 7 }
    bindings.registerTelegramLifecycleRuntimeHooks({
      pi: { on: (name, handler) => hooks.set(name, handler) },
      publicationRuntime: {
        capture: () => ({ target, isCurrent: () => true }),
        enqueue: async task => {
          published.push(task)
          await task()
        },
      },
      activeTurnRuntime: { get: () => undefined },
      lifecycle: { setCompactionInProgress: value => state.push(value) },
      activityRuntime: {
        onCompactionStart: reason => activity.push(reason),
        onCompactionEnd: () => activity.push("end"),
        onCompactionAbandoned: () => activity.push("abandoned"),
      },
      updateStatus() {},
      deferredQueueDispatchRuntime: { request() {} },
      canSendAgentActivity: () => false,
      sendMarkdownReply: async (...args) => published.push(args),
      sendTextReply: async (...args) => published.push(args),
      modelContextAvailabilityRuntime: { reconcile() {} },
      configStore: {},
      typing: {},
      telegramQueueStore: {},
      modelSwitchController: {},
      previewRuntime: {},
      buttonActionStore: {},
      abort: {},
      promptDispatchRuntime: {},
    })
    const ctx = { mode: "tui" }
    await hooks.get("session_before_compact")({ reason: "threshold" }, ctx)
    const event =
      outcome === "success" ? "session_compact" : "session_compact_failed"
    await hooks.get(event)(
      { reason: "threshold", aborted: outcome === "cancelled" },
      ctx,
    )
    assert.deepEqual(state, [true, false])
    assert.deepEqual(activity, [
      "threshold",
      outcome === "success" ? "end" : "abandoned",
    ])
    assert.deepEqual(published, [])
  })
}

test("instance delivery never falls back to the shared chat or another session", () => {
  const resolveTarget = delivery.resolveTelegramDeliveryInstanceTarget
  const view = {
    canDeliver: true,
    ownsDirect: true,
    threaded: false,
    allowedChatId: 42,
    liveTargets: [],
  }
  const topic = { chatId: 42, threadId: 7 }
  assert.equal(resolveTarget(view), undefined)
  for (const leaderTarget of [
    { chatId: 42 },
    { ...topic, chatId: 43 },
    { ...topic, threadId: 0 },
    { ...topic, threadId: 1.5 },
    { ...topic, threadId: Number.MAX_SAFE_INTEGER + 1 },
  ])
    assert.equal(resolveTarget({ ...view, leaderTarget }), undefined)
  assert.equal(resolveTarget({ ...view, followerTarget: topic }), undefined)
  assert.equal(
    resolveTarget({ ...view, ownsDirect: false, leaderTarget: topic }),
    undefined,
  )
})

test("Threaded Mode routes instance delivery only to assigned topics", () => {
  const resolveTarget = delivery.resolveTelegramDeliveryInstanceTarget
  const view = {
    canDeliver: true,
    ownsDirect: true,
    threaded: true,
    allowedChatId: 42,
    liveTargets: [],
  }
  const topic = { chatId: 42, threadId: 7 }
  assert.equal(resolveTarget(view), undefined)
  assert.equal(
    resolveTarget({ ...view, leaderTarget: { chatId: 42 } }),
    undefined,
  )
  assert.equal(delivery.resolveTelegramDeliveryAggregateTarget(view), undefined)
  assert.deepEqual(resolveTarget({ ...view, leaderTarget: topic }), topic)
  assert.deepEqual(
    resolveTarget({ ...view, ownsDirect: false, followerTarget: topic }),
    topic,
  )
  assert.equal(
    resolveTarget({ ...view, canDeliver: false, leaderTarget: topic }),
    undefined,
  )
})

test("a duplicate extension cannot replace the active delivery runtime", async () => {
  const calls = []
  const hooks = name => {
    const handlers = new Map()
    polling.registerTelegramLifecycleHooks(
      { on: (key, fn) => handlers.set(key, fn) },
      {
        onSessionStart: async () => calls.push(`start ${name}`),
        onSessionShutdown: async () => calls.push(`stop ${name}`),
      },
    )
    return event => handlers.get(event)({ reason: "reload" }, ctx)
  }
  const ctx = {
    mode: "tui",
    sessionManager: { getSessionFile: () => "/fixture", getEntries: () => [] },
  }
  const a = hooks("a"),
    b = hooks("b")
  await Promise.all([a("session_start"), b("session_start")])
  await b("session_shutdown")
  await a("session_shutdown")
  await b("session_start")
  await b("session_shutdown")
  assert.deepEqual(calls, ["start a", "stop a", "start b", "stop b"])
})

test("two extension instances in one process cannot compete for the same session", async () => {
  const ctx = {
    mode: "tui",
    cwd: "/duplicate",
    sessionManager: {
      getSessionFile: () => "/duplicate/session",
      getEntries: () => [],
    },
  }
  const starts = []
  const create = id =>
    polling.createTelegramConnectionLifecycle({
      intent: polling.createTelegramConnectionIntentRuntime({ store: {} }),
      getGeneration: () => 1,
      isCurrent: () => true,
      getProfileName: () => undefined,
      isConnected: () => false,
      activateProfile: () => true,
      start: async () => {
        starts.push(id)
        return { ok: true }
      },
      recordError: assert.fail,
    })
  const a = create("a"),
    b = create("b"),
    c = create("c")
  const start = runtime =>
    runtime.prepare({ reason: "reload" }, ctx)()?.(() => {})
  const shutdown = runtime =>
    runtime.onSessionShutdown({ reason: "reload" }, ctx)
  await Promise.all([start(a), start(b)])
  assert.deepEqual(starts, ["a"])
  shutdown(b)
  await start(c)
  assert.deepEqual(starts, ["a"])
  shutdown(a)
  await start(c)
  assert.deepEqual(starts, ["a", "c"])
  shutdown(a)
  await start(b)
  assert.deepEqual(starts, ["a", "c"])
  shutdown(c)
})

test("startup and session replacement use one locked reconnect per generation", async () => {
  const ctx = {
    mode: "tui",
    cwd: "/fixture",
    sessionManager: { getSessionFile: () => "/session", getEntries: () => [] },
  }
  let generation = 1
  let starts = 0
  let ready = 0
  const runtime = polling.createTelegramConnectionLifecycle({
    intent: polling.createTelegramConnectionIntentRuntime({ store: {} }),
    getGeneration: () => generation,
    isCurrent: current => current === ctx,
    getProfileName: () => undefined,
    isConnected: () => true,
    activateProfile: () => true,
    start: async (current, check) => {
      assert.equal(current, ctx)
      check()
      starts++
      return { ok: true }
    },
    recordError: assert.fail,
  })
  const connected = () => ready++
  for (const reason of ["startup", "reload", "resume", "new", "fork"]) {
    const run = runtime.prepare({ reason }, ctx)()
    await run(connected)
    await run(connected)
    generation++
  }
  const stale = runtime.prepare({ reason: "reload" }, ctx)()
  generation++
  await stale(connected)
  runtime.onSessionShutdown({ reason: "quit" }, ctx)
  assert.equal(starts, 5)
  assert.equal(ready, 5)
})

test("only readiness timeouts retry, under the original session and profile", async () => {
  for (const scenario of [
    "ready",
    "superseded-leader",
    "disconnect",
    "switch",
    "profile",
    "denied",
    "expired",
    "connected",
  ]) {
    const intent = polling.createTelegramConnectionIntentRuntime({ store: {} })
    const warnings = []
    const delays = []
    let starts = 0
    let ready = 0
    let generation = 1
    let profile = "original"
    let connected = false
    const ctx = {
      mode: "tui",
      cwd: "/fixture",
      ui: { notify: message => warnings.push(message) },
      sessionManager: {
        getSessionFile: () => "/session",
        getEntries: () => [],
      },
    }
    const runtime = polling.createTelegramConnectionLifecycle({
      intent,
      getGeneration: () => generation,
      isCurrent: current => current === ctx,
      getProfileName: () => profile,
      isConnected: () => connected,
      activateProfile: () => true,
      recordError() {},
      async waitForLeaderRetry(ms) {
        delays.push(ms)
        if (scenario === "disconnect") intent.cancel()
        if (scenario === "switch") generation++
        if (scenario === "profile") profile = "other"
        if (scenario === "connected") connected = true
      },
      async start(_, check) {
        check()
        starts++
        if (
          (scenario === "ready" || scenario === "superseded-leader") &&
          starts === 2
        )
          return { ok: true }
        return {
          ok: false,
          message:
            scenario === "denied"
              ? "Denied"
              : scenario === "superseded-leader"
                ? "Telegram polling startup was cancelled or superseded."
                : "Timed out waiting for Telegram leader readiness.",
        }
      },
    })
    const run = runtime.prepare({ reason: "reload" }, ctx)()
    await run(() => ready++)
    runtime.onSessionShutdown({ reason: "quit" }, ctx)
    assert.equal(
      starts,
      scenario === "ready" || scenario === "superseded-leader"
        ? 2
        : scenario === "expired"
          ? 4
          : 1,
      scenario,
    )
    assert.equal(
      ready,
      scenario === "ready" || scenario === "superseded-leader" ? 1 : 0,
      scenario,
    )
    assert.equal(
      warnings.length,
      ["expired", "denied"].includes(scenario) ? 1 : 0,
      scenario,
    )
    if (scenario === "expired") assert.deepEqual(delays, [1000, 2000, 4000])
  }
})

test("confirmed disconnect writes the session opt-out", async () => {
  const entries = []
  const handlers = new Map()
  commands.registerTelegramBridgeCommands(
    {
      registerCommand: (name, command) => handlers.set(name, command.handler),
      appendEntry: (customType, data) =>
        entries.push({ type: "custom", customType, data }),
    },
    { stopPolling: async () => undefined, updateStatus() {} },
  )
  await handlers.get("telegram-disconnect")("", { ui: { notify() {} } })
  assert.deepEqual(entries, [
    { type: "custom", customType: "telegram-session-enabled", data: false },
  ])
})

for (const outcome of ["success", "failure", "exception"]) {
  test(`compact: ${outcome} keeps local status and sends no notifications`, async () => {
    const messages = []
    const state = []
    let dispatched = 0
    await commands.handleTelegramCompactCommand({
      isIdle: () => true,
      hasPendingMessages: () => false,
      hasActiveTelegramTurn: () => false,
      hasDispatchPending: () => false,
      hasQueuedTelegramItems: () => false,
      isCompactionInProgress: () => false,
      setCompactionInProgress: value => state.push(value),
      updateStatus() {},
      dispatchNextQueuedTelegramTurn: () => dispatched++,
      sendTextReply: async text => messages.push(text),
      compact({ onComplete, onError }) {
        if (outcome === "exception") throw new Error("offline")
        if (outcome === "failure") onError(new Error("offline"))
        else onComplete()
      },
    })
    assert.deepEqual(state, [true, false])
    assert.equal(dispatched, outcome === "exception" ? 0 : 1)
    assert.deepEqual(messages, [])
  })
}

test("only persistent interactive sessions without a disconnect request auto-connect", () => {
  const entries = []
  const ctx = {
    mode: "tui",
    sessionManager: {
      getSessionFile: () => "/session",
      getEntries: () => entries,
    },
  }
  const eligible = polling.shouldConnectTelegramSession
  assert.equal(eligible(ctx), true)
  for (const mode of ["rpc", "json", "print", "sdk"])
    assert.equal(eligible({ ...ctx, mode }), false)
  assert.equal(
    eligible({ ...ctx, sessionManager: { getSessionFile: () => undefined } }),
    false,
  )
  const marker = data => ({
    type: "custom",
    customType: "telegram-session-enabled",
    data,
  })
  entries.push(marker(false))
  assert.equal(eligible(ctx), false)
  entries.push(marker(true))
  assert.equal(eligible(ctx), true)
})
