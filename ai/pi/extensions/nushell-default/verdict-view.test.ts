import assert from "node:assert/strict"
import test from "node:test"
import { stripVTControlCharacters } from "node:util"
import { initTheme } from "@earendil-works/pi-coding-agent"
import { visibleWidth } from "@earendil-works/pi-tui"
import { verdictView } from "./verdict-view.ts"

test("verdicts render Markdown and wrap prose within narrow and wide panes", () => {
  initTheme("dark")
  for (const width of [42, 140]) {
    const rows = verdictView(
      "▲",
      `**Blocked** ${"verification needed ".repeat(10)}`,
    ).render(width)
    assert.match(rows[0] ?? "", /▲.*Blocked/u)
    assert.ok(rows.slice(1).every(row => row.startsWith("  ")))
    assert.ok(rows.every(row => visibleWidth(row) <= width))
    if (width > 80)
      assert.ok(
        rows.some(
          row => visibleWidth(stripVTControlCharacters(row).trimEnd()) > 80,
        ),
      )
    assert.ok(!rows.join("\n").includes("**Blocked**"))
  }
})
