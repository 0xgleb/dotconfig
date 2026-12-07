import assert from "node:assert/strict"
import test from "node:test"
import { renderTelegramUserMarkdown } from "./index.ts"

test("a Telegram prompt gets one plane icon and no duplicate historical clock", () => {
  const source =
    "[telegram] Can you see this?\n\n[time] 2026-12-07 14:55:20 America/Mexico_City"
  assert.equal(renderTelegramUserMarkdown(source), "✈︎ Can you see this?")
})

test("a Telegram prompt retains multi-line content and attachment information", () => {
  const source = "[telegram]\nhello\n\n[attachments]\n- /tmp/report.pdf"
  assert.equal(
    renderTelegramUserMarkdown(source),
    "✈︎\nhello\n\n[attachments]\n- /tmp/report.pdf",
  )
})

test("ordinary Markdown and in-body tag references are not changed", () => {
  for (const source of [
    "Local message\n\n[time] 2026-12-07 14:55:20 UTC",
    "An example: [telegram] Hello",
    "[telegram-link](/telegram)",
    "[telegram] a literal [time] marker",
    "[telegram] \n\n[time] 2026-12-07 14:55:20 UTC\n\nmore text",
  ]) {
    assert.equal(
      renderTelegramUserMarkdown(source),
      source.replace(/^\[telegram\](?= )/u, "✈︎"),
    )
  }
})
