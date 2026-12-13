import assert from "node:assert/strict"
import test from "node:test"
import { deliverReviewedReport } from "./telegram-reports.ts"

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
