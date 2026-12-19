import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { EventEmitter } from "node:events"
import { syncBuiltinESMExports } from "node:module"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import test from "node:test"

// Uses installed packages plus Dotconfig source. Fakes provider output, the classifier process, and the Telegram HTTP client.
process.env.PI_OFFLINE = "1"
const [dist, packageRoot] = process.argv.slice(2)
assert.ok(
  dist && packageRoot,
  "Pass the installed Pi dist and Telegram package directories",
)
const load = (root: string, path: string): Promise<Record<string, any>> =>
  import(pathToFileURL(resolve(root, path)).href)
const pi = (path: string) => load(dist, path)
const telegram = (path: string) => load(packageRoot, `dist/lib/${path}.js`)
const {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} = await pi("index.js")
const { fauxAssistantMessage, fauxToolCall } = await pi(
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

test("a paired Telegram prompt reaches the idle manager past a legacy expired deadline", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "dotconfig-telegram-regression-"))
  const originalEnv = {
    PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
    XDG_STATE_HOME: process.env.XDG_STATE_HOME,
  }
  process.env.PI_CODING_AGENT_DIR = cwd
  process.env.XDG_STATE_HOME = cwd
  t.after(async () => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(cwd, { recursive: true, force: true })
  })
  // Keep the real classifier boundary; provide a result for this synthetic read.
  const classifier = t.mock.method(
    childProcess,
    "spawn",
    (_command: string, args: readonly string[] = []) => {
      assert.ok(args.includes("--no-tools"))
      assert.ok(
        args.some(arg => arg.includes("Classify the supplied operation")),
      )
      assert.match(args.at(-1) ?? "", /manager_control/)
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: () => true,
      })
      queueMicrotask(() => {
        child.stdout.emit(
          "data",
          JSON.stringify({
            type: "message_end",
            message: fauxAssistantMessage(
              JSON.stringify({
                verdict: "allow",
                reason: "synthetic current-selection read",
              }),
            ),
          }) + "\n",
        )
        child.emit("close", 0)
      })
      return child as unknown as childProcess.ChildProcess
    },
  )
  syncBuiltinESMExports()
  t.after(() => {
    classifier.mock.restore()
    syncBuiltinESMExports()
  })
  const owner = 42
  const update = (id: number) => ({
    message: {
      message_id: 123,
      text: "Which worker is selected?",
      from: { id, is_bot: false },
      chat: { id, type: "private" },
    },
  })
  assert.equal(
    buildTelegramUpdateFlowAction(update(77), owner).authorization.kind,
    "deny",
  )
  const { authorization, message } = buildTelegramUpdateFlowAction(
    update(owner),
    owner,
  )
  assert.equal(authorization.kind, "allow")
  const sessionManager = SessionManager.inMemory(cwd)
  sessionManager.appendCustomEntry("pi.owner-work-allowance.v1", {
    version: 1,
    lastOwnerAt: 1,
    deadlineAt: 2,
    status: "expired",
  })
  sessionManager.appendCustomEntry("manager.target.v1", {
    version: 1,
    workerSessionId: "fixture-worker",
    cwd,
  })

  const settingsManager = SettingsManager.inMemory()
  let active: unknown
  let pending = false
  let starts = 0
  const target = createTelegramPrivateTarget(owner)
  const item = { kind: "prompt", chatId: owner, content: message.text, target }
  const outgoing: {
    chat_id?: number
    reply_parameters?: { message_id?: number }
  }[] = []
  const resources = new DefaultResourceLoader({
    cwd,
    agentDir: cwd,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    additionalExtensionPaths: [
      fileURLToPath(
        new URL(
          "../pi/extensions/classified-workflows/main.ts",
          import.meta.url,
        ),
      ),
    ],
    extensionFactories: [
      (api: { on: (event: string, cb: (event: any) => unknown) => void }) => {
        api.on("agent_start", () => {
          ++starts
          active = buildTelegramAgentStartPlan({
            queuedItems: [item],
            hasPendingDispatch: pending,
            hasActiveTurn: false,
          }).activeTurn
          pending = false
        })
        api.on("agent_end", async (event: { messages: unknown[] }) => {
          assert.equal(active, item)
          const reply = extractRunAssistantMessage(event.messages)
          assert.equal(reply.text, "Selected worker: fixture-worker")
          await sendTelegramRenderedChunks(
            owner,
            [{ text: reply.text }],
            {
              sendMessage: async (body: {
                chat_id?: number
                reply_parameters?: { message_id?: number }
              }) => {
                outgoing.push(body)
                return { message_id: 456 }
              },
            },
            { target, replyToMessageId: message.message_id },
          )
        })
      },
    ],
  })
  await resources.reload()
  const extensions = resources.getExtensions()
  assert.deepEqual(extensions.errors, [])
  extensions.runtime.flagValues.set("manager", true)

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
  modelRuntime.streamSimple = async (
    _model: unknown,
    context: {
      messages: {
        role: string
        toolName?: string
        isError?: boolean
        content?: { text?: string }[]
      }[]
    },
  ) => {
    ++modelCalls
    let response: { stopReason: string }
    if (modelCalls === 1) {
      assert.deepEqual(session.getActiveToolNames(), ["manager_control"])
      assert.ok(
        context.messages.some(
          entry =>
            entry.role === "user" &&
            entry.content?.some?.(part => part.text === message.text),
        ),
      )
      response = fauxAssistantMessage(
        [fauxToolCall("manager_control", { action: "current" })],
        { stopReason: "toolUse" },
      )
    } else {
      assert.equal(modelCalls, 2)
      const result = context.messages.findLast(
        entry => entry.role === "toolResult",
      )
      assert.equal(result?.toolName, "manager_control")
      assert.equal(result?.isError, false)
      assert.match(
        result?.content?.[0]?.text ?? "",
        /Current worker: fixture-worker at /,
      )
      response = fauxAssistantMessage("Selected worker: fixture-worker")
    }
    const stream = createAssistantMessageEventStream()
    stream.push({
      type: "done",
      reason: response.stopReason,
      message: response,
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
    tools: ["manager_control"],
  })
  t.after(async () => {
    await session.extensionRunner.emit({
      type: "session_shutdown",
      reason: "quit",
    })
    session.dispose()
  })
  const extensionErrors: unknown[] = []
  await session.bindExtensions({
    mode: "tui",
    onError: (error: unknown) => extensionErrors.push(error),
  })

  let submitted: Promise<unknown> | undefined
  executeTelegramQueueDispatchPlan(
    { kind: "prompt", item },
    {
      onPromptDispatchStart: () => {
        pending = true
      },
      sendUserMessage: (content: unknown) => {
        submitted = session.sendUserMessage(content)
      },
      onPromptDispatchFailure: assert.fail,
    },
  )
  assert.ok(submitted)
  await submitted
  assert.equal(starts, 1)
  assert.equal(pending, false)
  assert.equal(
    modelCalls,
    2,
    session.messages.findLast(
      (entry: { role: string; errorMessage?: string }) =>
        entry.role === "assistant",
    )?.errorMessage,
  )
  assert.deepEqual(extensionErrors, [])
  assert.ok(classifier.mock.callCount() >= 1)
  assert.equal(outgoing.length, 1)
  assert.equal(outgoing[0]?.chat_id, owner)
  assert.equal(outgoing[0]?.reply_parameters?.message_id, message.message_id)
})
