import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { registerOwnerAllowance } from "../pi/extensions/classified-workflows/owner-allowance-extension.ts"
import { OWNER_ALLOWANCE_ENTRY } from "../pi/extensions/classified-workflows/owner-allowance.ts"

process.env.PI_OFFLINE = "1"
const [dist, packageRoot] = process.argv.slice(2)
assert.ok(
  dist && packageRoot,
  "Pass the managed Pi dist and the installed Telegram package root",
)
const load = (base, path) => import(pathToFileURL(resolve(base, path)).href)
const {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} = await load(dist, "index.js")
const { fauxText, fauxAssistantMessage } = await load(
  dist,
  "../node_modules/@earendil-works/pi-ai/dist/providers/faux.js",
)
const { createAssistantMessageEventStream } = await load(
  dist,
  "../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js",
)
const { executeTelegramQueueDispatchPlan } = await load(
  packageRoot,
  "dist/lib/queue.js",
)

test("installed Telegram queue remains pending when the unmodified manager allowance handles input", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-telegram-deadline-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const settingsManager = SettingsManager.inMemory()
  const sessionManager = SessionManager.inMemory(cwd)
  const deadlineAt = Date.now() - 1_000
  sessionManager.appendCustomEntry(OWNER_ALLOWANCE_ENTRY, {
    version: 1,
    lastOwnerAt: deadlineAt - 7_200_000,
    deadlineAt,
    status: "expired",
  })
  const observed = []
  let guard
  const resources = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      pi => {
        assert.equal(typeof pi.registerModelInputDeliveryGuard, "undefined")
        guard = registerOwnerAllowance(pi, () => {})
      },
      pi =>
        pi.on("input", event => {
          observed.push(event.source)
          return { action: "continue" }
        }),
    ],
  })
  await resources.reload()
  const modelRuntime = await ModelRuntime.create({
    modelsPath: null,
    authPath: join(cwd, "auth.json"),
    refreshOnCreate: false,
  })
  const model = {
    id: "fixture",
    name: "Fixture",
    api: "openai-responses",
    provider: "openai",
    baseUrl: "http://127.0.0.1:1",
    reasoning: false,
    input: ["text"],
    contextWindow: 4096,
    maxTokens: 512,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  }
  modelRuntime.hasConfiguredAuth = () => true
  let modelCalls = 0
  modelRuntime.streamSimple = async () => {
    ++modelCalls
    const stream = createAssistantMessageEventStream()
    stream.push({
      type: "done",
      reason: "stop",
      message: fauxAssistantMessage([fauxText("pong")]),
    })
    return stream
  }
  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    model,
    modelRuntime,
    settingsManager,
    sessionManager,
    resourceLoader: resources,
    noTools: "all",
  })
  t.after(() => {
    guard?.dispose()
    session.dispose()
  })

  let pending = false
  let dispatchErrors = 0
  let starts = 0
  let submitted
  session.subscribe(event => {
    if (event.type === "agent_start") ++starts
  })
  const sendViaExtension = async () => {
    executeTelegramQueueDispatchPlan(
      {
        kind: "prompt",
        item: {
          kind: "prompt",
          chatId: 1,
          content: "ping",
          target: { chatId: 1 },
        },
      },
      {
        onPromptDispatchStart: () => {
          pending = true
        },
        sendUserMessage: (content, options) => {
          submitted = session.sendUserMessage(content, options)
        },
        onPromptDispatchFailure: () => {
          ++dispatchErrors
        },
      },
    )
    assert.ok(submitted)
    await submitted
  }
  await sendViaExtension()
  assert.equal(guard.admit()._tag, "Left")
  assert.equal(pending, true)
  assert.equal(dispatchErrors, 0)
  assert.equal(starts, 0)
  assert.equal(modelCalls, 0)

  await session.prompt("ping", { source: "interactive" })
  assert.ok(observed.includes("interactive"))
  assert.equal(starts, 1)
  assert.equal(modelCalls, 1)
  assert.equal(guard.admit()._tag, "Right")
  await sendViaExtension()
  assert.ok(observed.includes("extension"))
  assert.equal(starts, 2)
  assert.equal(modelCalls, 2)
})
