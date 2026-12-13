import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const load = name =>
  import(pathToFileURL(resolve(process.argv[2], `dist/lib/${name}.js`)).href)
const commands = await load("commands")
const polling = await load("lifecycle")

test("confirmed disconnect survives a reload", async () => {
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
