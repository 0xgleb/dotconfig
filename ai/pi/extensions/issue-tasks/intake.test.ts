import assert from "node:assert/strict"
import test from "node:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { registerWorkIntake, pickupScope } from "./intake.ts"

const fixture = () => {
  const sent: unknown[] = []
  const messages: string[] = []
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>()
  const entries: unknown[] = []
  const host = {
    appendEntry: (customType: string, data: unknown) =>
      entries.push({ type: "custom", customType, data }),
    on: (name: string, handler: (event: unknown, ctx: unknown) => unknown) =>
      handlers.set(name, handler),
    registerCommand: (
      name: string,
      command: { handler: (args: unknown, ctx: unknown) => unknown },
    ) => handlers.set(name, command.handler),
    sendUserMessage: (...args: unknown[]) => sent.push(args),
  }
  registerWorkIntake(host as unknown as ExtensionAPI)
  const ctx = {
    sessionManager: { getBranch: () => entries },
    hasUI: true,
    ui: { notify: (text: string) => messages.push(text) },
    hasPendingMessages: () => false,
    isIdle: () => true,
  }
  const emit = (name: string, value: unknown) =>
    handlers.get(name)?.(value, ctx)
  return { emit, sent, messages, entries }
}

test("a resumed project leaves narrower suspensions in force", async () => {
  const { emit, messages, entries } = fixture()
  await emit("work", "autonomous owner/repo")
  await emit("work", "suspend outcome owner/repo#4")
  await emit("work", "suspend project personal")
  assert.equal(pickupScope(entries)("personal", "owner/repo#5"), false)
  await emit("work", "resume project personal")
  assert.equal(pickupScope(entries)("personal", "owner/repo#5"), true)
  assert.equal(pickupScope(entries)("personal", "owner/repo#4"), false)
  assert.equal(pickupScope(entries)("personal", "other/repo#5"), false)
  await emit("work", "status")
  assert.match(messages.at(-1) ?? "", /outcome owner\/repo#4/)
  assert.doesNotMatch(messages.at(-1) ?? "", /project personal/)
})

test("a bounded research pool returns to discussion after its last request", async () => {
  const { emit, sent, messages } = fixture()
  await emit("work", "autonomous owner/repo")
  await emit("work", "research Compare protocols")
  assert.deepEqual(sent, [["Compare protocols", { deliverAs: "followUp" }]])
  await emit("agent_settled", { aborted: false })
  await emit("work", "status")
  assert.match(messages.at(-1) ?? "", /interactive/)
  assert.equal(sent.length, 1)
})
