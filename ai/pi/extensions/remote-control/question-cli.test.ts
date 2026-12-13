import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { Effect } from "effect"
import { telegramQuestionDatabasePath } from "./paths.ts"
import { makeRemoteBridgeStore } from "./sqlite-store.ts"
import {
  createTelegramQuestionRelay,
  type TelegramQuestionTransport,
} from "./telegram-question-delivery.ts"

const cli = fileURLToPath(new URL("./bridge-cli.ts", import.meta.url))

test("pi-bridge CLI questions share the active stock relay, not the legacy work store", async t => {
  const stateRoot = mkdtempSync(join(tmpdir(), "pi-question-cli-"))
  const store = makeRemoteBridgeStore(
    telegramQuestionDatabasePath(stateRoot, stateRoot),
  )
  const run = (args: string[], input?: string) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, ...args], {
        env: { ...process.env, XDG_STATE_HOME: stateRoot },
        encoding: "utf8",
        input,
      }),
    ).result
  const cards: string[] = []
  let handler:
    | Parameters<TelegramQuestionTransport["registerTelegramUpdateHandler"]>[0]
    | undefined
  const relay = createTelegramQuestionRelay(
    store,
    {
      async sendTelegramView({ text }) {
        cards.push(text)
        return {
          ok: true,
          value: { target: { chatId: 77 }, messageIds: [cards.length] },
        }
      },
      registerTelegramUpdateHandler(callback) {
        handler = callback
        return () => {
          handler = undefined
        }
      },
    },
    () => {},
  )
  t.after(() => {
    relay.close()
    rmSync(stateRoot, { recursive: true, force: true })
  })
  const identity = ["--agent", "test-issue"] as const
  const first = run(["ask", ...identity], "Review question one?")
  const second = run(["ask", ...identity], "Review question two?")
  assert.notEqual(first.questionId, second.questionId)
  assert.equal(first.agentId, "test-issue")
  assert.equal(run(["answer", ...identity]).status, "pending")
  await relay.drain()
  assert.equal(cards.length, 2)
  assert.match(cards[0]!, /question one/)
  assert.match(cards[1]!, /question two/)
  await relay.drain()
  assert.equal(cards.length, 2)
  assert.ok(handler)
  const reply = (from: number, messageId: number) => ({
    message: {
      chat: { type: "private", id: 77 },
      from: { id: from, is_bot: false },
      text: "Proceed",
      reply_to_message: { message_id: messageId },
    },
  })
  assert.equal(await handler(reply(78, 1), { assertCurrent() {} }), "pass")
  assert.equal(await handler(reply(77, 999), { assertCurrent() {} }), "pass")
  assert.equal(await handler(reply(77, 2), { assertCurrent() {} }), "consume")
  assert.deepEqual(run(["answer", ...identity]), {
    agentId: "test-issue",
    questionId: second.questionId,
    answer: "Proceed",
  })
  assert.equal(run(["answer", ...identity]).status, "pending")
  assert.equal(
    run(["dismiss", ...identity, "--question", String(first.questionId)])
      .status,
    "dismissed",
  )
  assert.equal(await handler(reply(77, 1), { assertCurrent() {} }), "consume")
  assert.equal(run(["answer", ...identity]).status, "pending")
})
