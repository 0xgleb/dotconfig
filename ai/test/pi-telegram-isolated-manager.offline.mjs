import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"

// Arguments: built Pi dist directory, patched pi-telegram package root.
// No credentials, production sessions, polling, model calls, or outbound I/O.
process.env.PI_OFFLINE = "1"
assert.ok(
  process.argv[2] && process.argv[3],
  "Pass the Pi dist and Telegram package directories",
)
const load = (base, path) => import(pathToFileURL(resolve(base, path)).href)
const piDist = process.argv[2]
const telegram = path => load(process.argv[3], `dist/lib/${path}.js`)
const pi = path => load(piDist, path)
const {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} = await pi("index.js")
const { fauxText, fauxAssistantMessage } = await pi(
  "../node_modules/@earendil-works/pi-ai/dist/providers/faux.js",
)
const { createAssistantMessageEventStream } = await pi(
  "../node_modules/@earendil-works/pi-ai/dist/utils/event-stream.js",
)
const { buildTelegramUpdateFlowAction } = await telegram("updates")
const { buildTelegramAgentStartPlan, executeTelegramQueueDispatchPlan } =
  await telegram("queue")
const { extractRunAssistantMessage, sendTelegramRenderedChunks } =
  await telegram("replies")
const { createTelegramPrivateTarget } = await telegram("target")

const owner = 42
const update = id => ({
  message: {
    message_id: 123,
    text: "Isolated ping",
    from: { id, is_bot: false },
    chat: { id, type: "private" },
  },
})

test("isolated manager admits the paired sender only", () => {
  assert.equal(
    buildTelegramUpdateFlowAction(update(77), owner).authorization.kind,
    "deny",
  )
  assert.equal(
    buildTelegramUpdateFlowAction(update(owner), undefined).authorization.kind,
    "pair",
  )
  assert.equal(
    buildTelegramUpdateFlowAction(update(owner), owner).authorization.kind,
    "allow",
  )
})

test("the exact Telegram prompt gets a reply from real tool-free Pi", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "pi-tg-manager-fixture-"))
  t.after(() => rm(cwd, { force: true, recursive: true }))
  const { authorization, message } = buildTelegramUpdateFlowAction(
    update(owner),
    owner,
  )
  assert.equal(authorization.kind, "allow")

  const settings = SettingsManager.inMemory()
  const resources = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager: settings,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  })
  await resources.reload()
  const runtime = await ModelRuntime.create({
    modelsPath: null,
    authPath: join(cwd, "auth.json"),
    refreshOnCreate: false,
  })
  const model = {
    id: "isolated-fixture",
    name: "Isolated fixture",
    api: "openai-responses",
    provider: "openai",
    baseUrl: "http://127.0.0.1:1",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 4096,
    maxTokens: 512,
  }
  runtime.hasConfiguredAuth = () => true
  const invocations = []
  runtime.streamSimple = async (_model, context) => {
    invocations.push(context)
    const result = fauxAssistantMessage([fauxText("Isolated pong")])
    const stream = createAssistantMessageEventStream()
    stream.push({ type: "done", reason: "stop", message: result })
    return stream
  }
  const { session } = await createAgentSession({
    cwd,
    agentDir: cwd,
    model,
    modelRuntime: runtime,
    settingsManager: settings,
    resourceLoader: resources,
    sessionManager: SessionManager.inMemory(cwd),
    noTools: "all",
  })
  t.after(() => session.dispose())

  const target = createTelegramPrivateTarget(message.chat.id)
  const item = {
    kind: "prompt",
    chatId: message.chat.id,
    content: message.text,
    target,
  }
  let active, submission
  session.subscribe(event => {
    if (event.type === "agent_start") {
      active = buildTelegramAgentStartPlan({
        queuedItems: [item],
        hasPendingDispatch: true,
        hasActiveTurn: false,
      }).activeTurn
    }
  })
  executeTelegramQueueDispatchPlan(
    { kind: "prompt", item },
    {
      onPromptDispatchStart: () => {},
      sendUserMessage: (content, options) => {
        submission = session.sendUserMessage(content, options)
      },
      onPromptDispatchFailure: assert.fail,
    },
  )
  assert.ok(submission)
  await submission
  assert.equal(active, item)
  assert.equal(invocations.length, 1)
  assert.equal(invocations[0].tools?.length ?? 0, 0)
  assert.equal(invocations[0].messages.at(-1)?.content[0]?.text, message.text)

  const reply = extractRunAssistantMessage(session.messages)
  assert.equal(reply.text, "Isolated pong")
  const outgoing = []
  const replyId = await sendTelegramRenderedChunks(
    message.chat.id,
    [{ text: reply.text }],
    {
      sendMessage: async body => {
        outgoing.push(body)
        return { message_id: 456 }
      },
    },
    { target, replyToMessageId: message.message_id },
  )
  assert.equal(replyId, 456)
  assert.equal(outgoing.length, 1)
  assert.equal(outgoing[0].chat_id, owner)
  assert.equal(outgoing[0].reply_parameters?.message_id, 123)
})
