import assert from "node:assert/strict"
import test from "node:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { registerWorkIntake, pickupScope } from "./intake.ts"

const fixture = (admit: (() => boolean) | null = () => true) => {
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
    sendMessage: (...args: unknown[]) => sent.push(args),
  }
  if (admit === null) registerWorkIntake(host as unknown as ExtensionAPI)
  else registerWorkIntake(host as unknown as ExtensionAPI, admit)
  const ctx = {
    sessionManager: { getBranch: () => entries },
    hasUI: true,
    ui: { notify: (text: string) => messages.push(text) },
    hasPendingMessages: () => false,
    isIdle: () => true,
  }
  const emit = (name: string, value: unknown) =>
    handlers.get(name)?.(value, ctx)
  return { emit, sent, messages, entries, ctx }
}

test("a host without a continuation guard cannot start autonomous work", async () => {
  const { emit, sent } = fixture(null)
  await emit("work", "autonomous 0xgleb/dotconfig")
  await emit("agent_settled", { aborted: false })
  assert.deepEqual(sent, [])
})

test("autonomous activation waits for settlement and does not loop on no pickup", async () => {
  const { emit, sent, ctx } = fixture()
  ctx.isIdle = () => false
  await emit("work", "autonomous 0xgleb/dotconfig")
  assert.equal(sent.length, 0)
  ctx.isIdle = () => true
  await emit("agent_settled", { aborted: false })
  assert.equal(sent.length, 1)
  assert.match(JSON.stringify(sent), /0xgleb\/dotconfig/)
  assert.match(JSON.stringify(sent), /personal/)
  await emit("agent_settled", { aborted: false })
  assert.equal(sent.length, 1)
})

test("pause, pending input, a suspended scope and an aborted run suppress automatic pickup", async () => {
  for (const reason of ["pause", "pending", "suspended", "abort"]) {
    const { emit, sent, ctx } = fixture(() => reason !== "pause")
    ctx.isIdle = () => false
    if (reason === "suspended") await emit("work", "suspend project personal")
    await emit("work", "autonomous 0xgleb/dotconfig")
    ctx.isIdle = () => true
    ctx.hasPendingMessages = () => reason === "pending"
    await emit("agent_settled", { aborted: reason === "abort" })
    assert.deepEqual(sent, [])
  }
})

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
