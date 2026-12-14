import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout } from "node:timers/promises"
import test from "node:test"
import { Effect } from "effect"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { makeRemoteBridgeStore } from "../remote-control/sqlite-store.ts"
import type { TelegramQuestionTransport } from "../remote-control/telegram-question-delivery.ts"
import {
  QUESTION_REMOTE_RESOLUTION_EVENT,
  QUESTION_STATE_EVENT,
} from "../shared/question-events.ts"
import { registerTelegramQuestionSession } from "./telegram-questions.ts"

type Callback = (...args: unknown[]) => void
type UpdateHandler = Parameters<
  TelegramQuestionTransport["registerTelegramUpdateHandler"]
>[0]

const session = (id: string, role: "manager-unavailable" | "worker") => {
  const listeners = new Map<string, Callback>()
  const events = new Map<string, Callback>()
  const resolutions: unknown[] = []
  const context = {
    cwd: `/private/test/${id}`,
    sessionManager: { getSessionId: () => id, getBranch: () => [] },
    ui: { setStatus: () => {} },
  }
  const emit = (key: string, data: unknown): void => {
    if (
      key === "pi:manager-session-binding.v1" &&
      role === "manager-unavailable"
    )
      (data as { accept: (value: unknown) => void }).accept({
        role,
        message: "No selected worker",
      })
    if (key === QUESTION_REMOTE_RESOLUTION_EVENT) resolutions.push(data)
    events.get(key)?.(data)
  }
  return {
    api: {
      on: (key: string, callback: Callback) => listeners.set(key, callback),
      events: {
        on: (key: string, callback: Callback) => events.set(key, callback),
        emit,
      },
    } as unknown as ExtensionAPI,
    emit,
    resolutions,
    start: () => listeners.get("session_start")?.({}, context),
    stop: () => listeners.get("session_shutdown")?.({}, { ...context }),
  }
}

const waitFor = async (condition: () => boolean) => {
  const until = Date.now() + 5_000
  while (!condition()) {
    assert.ok(Date.now() < until, "condition did not become true")
    await setTimeout(20)
  }
}

test("manager polling first sends CLI and own cards but leaves native cards to their worker", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-telegram-topic-"))
  const store = makeRemoteBridgeStore(join(dir, "bridge.sqlite"))
  const manager = session("manager", "manager-unavailable")
  const cards: string[] = []
  try {
    for (const id of ["worker", "cli:build"]) {
      const now = Date.now()
      await Effect.runPromise(
        store.heartbeatAgent({
          id,
          label: id,
          cwd: "/test",
          accepting: false,
          workDelivery: "monitor-only",
          now,
          ttlMs: 300_000,
        }),
      )
      await Effect.runPromise(
        store.syncQuestions({
          agentId: id,
          questions: [{ id: 1, question: `For ${id}`, status: "pending" }],
          now,
        }),
      )
    }
    registerTelegramQuestionSession(manager.api, store, async () => ({
      registerTelegramUpdateHandler: () => () => {},
      async sendTelegramView(view) {
        const id = cards.push(view.text)
        return { ok: true, value: { target: { chatId: 77 }, messageIds: [id] } }
      },
    }))
    manager.emit(QUESTION_STATE_EVENT, {
      questions: [{ id: 1, question: "For manager", status: "pending" }],
    })
    manager.start()
    await waitFor(
      () =>
        cards.some(card => card.includes("For manager")) &&
        cards.some(card => card.includes("For cli:build")),
    )
    assert.equal(cards.length, 2)
    assert.equal(
      await Effect.runPromise(
        store.hasTelegramQuestionAttempt({ agentId: "worker", questionId: 1 }),
      ),
      false,
    )
  } finally {
    manager.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

for (const withManager of [false, true])
  test(`a worker receives one bound reply with manager present: ${withManager}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-telegram-question-session-"))
    const store = makeRemoteBridgeStore(join(dir, "bridge.sqlite"))
    const manager = session("manager", "manager-unavailable")
    const worker = session("worker", "worker")
    let managerUpdate: UpdateHandler | undefined
    let workerUpdate: UpdateHandler | undefined
    const cards: string[] = []
    registerTelegramQuestionSession(manager.api, store, async () => ({
      registerTelegramUpdateHandler(handler) {
        managerUpdate = handler
        return () => {
          managerUpdate = undefined
        }
      },
      async sendTelegramView(view) {
        cards.push(view.text)
        return { ok: true, value: { target: { chatId: 77 }, messageIds: [23] } }
      },
    }))
    registerTelegramQuestionSession(worker.api, store, async () => ({
      registerTelegramUpdateHandler(handler) {
        workerUpdate = handler
        return () => {
          workerUpdate = undefined
        }
      },
      async sendTelegramView(view) {
        cards.push(view.text)
        return { ok: true, value: { target: { chatId: 77 }, messageIds: [23] } }
      },
    }))
    try {
      if (withManager) manager.start()
      worker.start()
      worker.emit(QUESTION_STATE_EVENT, {
        questions: [
          { id: 1, question: "Use the synthetic project?", status: "pending" },
        ],
      })
      await waitFor(() => cards.length === 1)
      assert.match(cards[0]!, /Use the synthetic project/)
      const receive = withManager ? managerUpdate : workerUpdate
      assert.ok(receive)
      const update = {
        message: {
          chat: { type: "private", id: 77 },
          from: { id: 77, is_bot: false },
          text: "Yes",
          reply_to_message: { message_id: 23 },
        },
      }
      assert.equal(await receive(update, { assertCurrent() {} }), "consume")
      await waitFor(() => worker.resolutions.length === 1)
      assert.deepEqual(worker.resolutions, [{ id: 1, answer: "Yes" }])
      assert.deepEqual(manager.resolutions, [])
      assert.equal(cards.length, 1)
    } finally {
      manager.stop()
      worker.stop()
      rmSync(dir, { recursive: true, force: true })
    }
    assert.equal(managerUpdate, undefined)
  })
