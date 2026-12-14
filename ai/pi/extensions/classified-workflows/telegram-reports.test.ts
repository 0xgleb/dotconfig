import assert from "node:assert/strict"
import test from "node:test"
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import { Either } from "effect"
import { createOwnerAllowance } from "./owner-allowance.ts"
import {
  deliverReviewedReport,
  registerTelegramReports,
} from "./telegram-reports.ts"

test("the active host reviews and delivers exact stakeholder text without an owner banner", async t => {
  const guard = createOwnerAllowance({
    now: Date.now,
    schedule: (callback, delay) => setTimeout(callback, delay),
    clear: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    persist: () => {},
    cancel: () => {},
  })
  t.after(() => guard.dispose())
  assert.ok(Either.isRight(guard.ownerInput(Date.now())))
  const tools = new Map<
    string,
    { execute: (...args: unknown[]) => Promise<unknown> }
  >()
  const hooks = new Map<string, (...args: unknown[]) => void>()
  const pi = {
    registerTool: (tool: {
      name: string
      execute: (...args: unknown[]) => Promise<unknown>
    }) => tools.set(tool.name, tool),
    on: (name: string, handler: (...args: unknown[]) => void) =>
      hooks.set(name, handler),
    events: { emit: () => {} },
    getSessionName: () => "Fixture",
    appendEntry: () => {},
  } as unknown as ExtensionAPI
  const notifications: unknown[] = []
  const ctx = {
    cwd: "/fixture",
    sessionManager: { getSessionId: () => "test", getBranch: () => [] },
    ui: {
      notify: (...args: unknown[]) => notifications.push(args),
      setStatus: () => {},
    },
  }
  const sent: string[] = []
  const ports = [
    async () =>
      JSON.stringify({
        admissible: true,
        reason: "Clear.",
        coverage: "complete",
      }),
    async (text: string) => {
      sent.push(text)
      return { outcome: "delivered" as const }
    },
  ] as const
  registerTelegramReports(pi, guard, ...ports)
  hooks.get("session_start")?.({}, ctx)
  t.after(() => hooks.get("session_shutdown")?.())
  const tool = tools.get("deliver_stakeholder_update")
  assert.ok(tool)
  const text = "Итоги проверки\n\nОбновление готово."
  await tool.execute("call", { text }, undefined, undefined, ctx)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(sent, [text])
  await tools
    .get("report_owner")
    ?.execute("owner", { text }, undefined, undefined, ctx)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.match(sent[1] ?? "", /^\*\*Agent report\*\*/)
  assert.deepEqual(notifications, [])
})

const signal = new AbortController().signal

test("reports require a confirmed receipt in the paired instance", async () => {
  const sent: string[] = []
  const result = await deliverReviewedReport(
    "[Issue](https://github.com/0xgleb/dotconfig/issues/456)",
    signal,
    async () => ({
      async sendTelegramView(view, options) {
        assert.equal(options.scope.kind, "instance")
        sent.push(view.text)
        return { ok: true, value: { target: { chatId: 7 }, messageIds: [11] } }
      },
    }),
  )
  assert.equal(result.outcome, "delivered")
  assert.match(sent.join(""), /<a href="https:\/\/github.com/)
})

test("an unavailable transport, rejected send and uncertain send remain distinct", async () => {
  const missing = await deliverReviewedReport(
    "Report",
    signal,
    async () => undefined,
  )
  assert.equal(missing.outcome, "undelivered")
  for (const reason of [
    "runtime-unavailable",
    "target-unavailable",
    "target-unauthorized",
    "commit-unknown",
  ]) {
    const result = await deliverReviewedReport("Report", signal, async () => ({
      async sendTelegramView() {
        return { ok: false, reason }
      },
    }))
    if (reason !== "commit-unknown") {
      assert.ok(result.outcome === "undelivered")
      assert.ok(result.reason.includes(reason), result.reason)
    }
    assert.equal(
      result.outcome,
      reason === "commit-unknown" ? "uncertain" : "undelivered",
    )
  }
})
