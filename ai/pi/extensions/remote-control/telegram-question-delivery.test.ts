import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { Effect } from "effect"
import { makeRemoteBridgeStore } from "./sqlite-store.ts"
import {
  createTelegramQuestionRelay,
  loadTelegramQuestionTransport,
  type TelegramQuestionTransport,
} from "./telegram-question-delivery.ts"

test("delivery follows the npm installation until the managed package is activated", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-telegram-upgrade-"))
  const previous = process.env.PI_CODING_AGENT_DIR
  try {
    process.env.PI_CODING_AGENT_DIR = root
    for (const path of [
      "npm/node_modules/@llblab/pi-telegram",
      "packages/pi-telegram",
    ]) {
      const dir = join(root, path)
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name: "@llblab/pi-telegram",
          exports: { "./delivery": "./api.mjs", "./updates": "./api.mjs" },
        }),
      )
      writeFileSync(
        join(dir, "api.mjs"),
        `export const sendTelegramView = () => ${JSON.stringify(path)}; export const registerTelegramUpdateHandler = () => {}`,
      )
      const transport = await loadTelegramQuestionTransport()
      assert.ok(transport)
      assert.equal(
        Reflect.apply(transport.sendTelegramView, undefined, []),
        path,
      )
    }
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR
    else process.env.PI_CODING_AGENT_DIR = previous
    rmSync(root, { recursive: true, force: true })
  }
})

type Handler = Parameters<
  TelegramQuestionTransport["registerTelegramUpdateHandler"]
>[0]

const setup = async (
  use: (
    store: ReturnType<typeof makeRemoteBridgeStore>,
    seed: (id: string) => Promise<void>,
  ) => Promise<void>,
) => {
  const dir = mkdtempSync(join(tmpdir(), "pi-stock-telegram-questions-"))
  const store = makeRemoteBridgeStore(join(dir, "bridge.sqlite"))
  try {
    await use(store, async id => {
      await Effect.runPromise(
        store.heartbeatAgent({
          id,
          label: id,
          cwd: "/private/test",
          accepting: true,
          workDelivery: "native-pi",
          now: 1_000,
          ttlMs: 300_000,
        }),
      )
      await Effect.runPromise(
        store.syncQuestions({
          agentId: id,
          questions: [
            { id: 1, status: "pending", question: `Question for ${id}` },
          ],
          now: 1_000,
        }),
      )
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const reply = (sender: number, message: number) => ({
  message: {
    chat: { type: "private", id: 77 },
    from: { id: sender, is_bot: false },
    text: "my answer",
    reply_to_message: { message_id: message },
  },
})
const current = { assertCurrent() {} }

test("questions qualify by session, preserve explicit delivery, and only accept authenticated exact replies", async () =>
  setup(async (store, seed) => {
    await seed("sorcery")
    await seed("yielduck")
    await seed("already-handled")
    await Effect.runPromise(
      store.markQuestionDeliveredInConversation({
        agentId: "already-handled",
        questionId: 1,
        now: 1_001,
      }),
    )
    let handler: Handler | undefined
    const cards: string[] = []
    const transport: TelegramQuestionTransport = {
      registerTelegramUpdateHandler(callback) {
        handler = callback
        return () => {
          handler = undefined
        }
      },
      async sendTelegramView(view, target) {
        assert.equal(target.scope.kind, "instance")
        const message = cards.push(view.text)
        return {
          ok: true,
          value: { target: { chatId: 77 }, messageIds: [message] },
        }
      },
    }
    const relay = createTelegramQuestionRelay(
      store,
      transport,
      () => {},
      () => 2_000,
    )
    const competitor = createTelegramQuestionRelay(
      store,
      transport,
      () => {},
      () => 2_000,
    )
    try {
      await Promise.all([relay.drain(), competitor.drain()])
      assert.equal(cards.length, 2)
      assert.ok(cards.every(text => !text.includes("already-handled")))
      assert.ok(handler)
      const message =
        cards.findIndex(card => card.includes("Question for yielduck")) + 1
      assert.ok(message > 0)
      assert.equal(await handler(reply(13, message), current), "pass")
      assert.equal(await handler(reply(77, 999), current), "pass")
      assert.equal(await handler(reply(77, message)), "pass")
      assert.equal(await handler(reply(77, message), current), "consume")
      assert.equal(await handler(reply(77, message), current), "consume")
      assert.equal(
        await Effect.runPromise(
          store.takeQuestionResolution({ agentId: "sorcery", now: 2_001 }),
        ),
        undefined,
      )
      assert.deepEqual(
        await Effect.runPromise(
          store.takeQuestionResolution({ agentId: "yielduck", now: 2_001 }),
        ),
        {
          agentId: "yielduck",
          questionId: 1,
          answer: "my answer",
        },
      )
    } finally {
      relay.close()
      competitor.close()
    }
    assert.equal(handler, undefined)
  }))

test("transport unavailable can retry; commit-unknown remains reserved across manager restart", async () =>
  setup(async (store, seed) => {
    await seed("sorcery")
    let now = 2_000
    let sends = 0
    const key = { agentId: "sorcery", questionId: 1 }
    const messages: Array<string | undefined> = []
    const transport: TelegramQuestionTransport = {
      registerTelegramUpdateHandler: () => () => {},
      async sendTelegramView() {
        return {
          ok: false,
          reason: ++sends === 1 ? "runtime-unavailable" : "commit-unknown",
        }
      },
    }
    const relay = createTelegramQuestionRelay(
      store,
      transport,
      message => messages.push(message),
      () => now,
    )
    await relay.drain()
    assert.equal(
      await Effect.runPromise(store.hasTelegramQuestionAttempt(key)),
      false,
    )
    await relay.drain()
    assert.equal(sends, 1)
    now += 30_000
    await relay.drain()
    assert.equal(
      await Effect.runPromise(store.hasTelegramQuestionAttempt(key)),
      true,
    )
    assert.equal(await Effect.runPromise(store.isQuestionRelayed(key)), false)
    relay.close()
    const replacement = createTelegramQuestionRelay(
      store,
      transport,
      () => {},
      () => now,
    )
    await replacement.drain()
    replacement.close()
    assert.equal(sends, 2)
    assert.deepEqual(messages, [
      "Question delivery unavailable",
      "Question delivery unconfirmed",
    ])
  }))
