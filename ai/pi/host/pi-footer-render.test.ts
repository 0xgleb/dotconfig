// Run with Vitest next to the patched pi-footer's src/ and footer.settings.json.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { visibleWidth } from "@earendil-works/pi-tui"
import { expect, test } from "vitest"

import { normalizeConfig } from "./src/config.js"
import { renderStatuslines } from "./src/render.js"
import { WidgetStore } from "./src/widgets/store.js"

const config = normalizeConfig(
  JSON.parse(readFileSync(new URL("./footer.settings.json", import.meta.url))),
)
const store = WidgetStore.fromConfig({
  ...config,
  terminal: { ...config.terminal, colorLevel: "none" },
})
const cue = "2 · /questions"

const render = (
  width,
  cwd,
  branch,
  { pending = true, usageKnown = true, layout = store } = {},
) => {
  const lines = renderStatuslines(
    layout,
    {
      cwd,
      git: { branch },
      contextTokens: usageKnown ? 100_000 : undefined,
      contextMaxTokens: 500_000,
      model: "gpt-6.3-astra",
      provider: "openai-codex",
      thinkingLevel: "high",
    },
    width,
    {
      getExtensionStatuses: () =>
        new Map(pending ? [["pi-questions", `awaiting:${cue}`]] : []),
    },
  )
  expect(lines).toHaveLength(1)
  expect(visibleWidth(lines[0])).toBeLessThanOrEqual(width)
  return lines[0]
}

test("a long branch yields space to the whole pending cue", () => {
  const branch = `feat/${"long-".repeat(12)}branch`
  const cwd = join(homedir(), "code", "dataclique", "event-sorcery")
  const row = render(50, cwd, branch)
  expect(row).toContain("…/event-sorcery")
  expect(row).toContain(cue)
  expect(row).not.toContain(branch)
  expect(render(50, cwd, branch, { pending: false })).not.toContain(
    "/questions",
  )
  expect(render(visibleWidth(cue), cwd, branch)).toContain(cue)
})

test("narrow fallback keeps the one-cell home path instead of expanding it", () => {
  const row = render(28, homedir(), "main")
  expect(row).toMatch(/^ \S+ ~/u)
  expect(row).toContain(cue)
})

test("the context window follows the same thin meter on a wide pane", () => {
  const row = render(108, join(homedir(), ".config"), "main", {
    pending: false,
  })
  expect(row).toContain("~/.config")
  expect(row).toMatch(/━━──────── 500k/iu)
  expect(row).toContain("gpt-6.3-astra")
})

test("known capacity is shown before usage becomes available", () => {
  const row = render(108, homedir(), "main", {
    usageKnown: false,
    pending: false,
  })
  expect(row).toContain("? 500k")
})

test("an overflowing path also shortens on the right of the flex separator", () => {
  const line = config.lines[0]
  const widget = type => line.find(entry => entry.type === type)
  const layout = WidgetStore.fromConfig({
    ...config,
    terminal: store.settings.terminal,
    lines: [[widget("git-branch"), widget("flex-separator"), widget("cwd")]],
  })
  const cwd = join(homedir(), "a-very-long-parent-directory", "project")
  expect(render(28, cwd, "main", { layout })).toContain("…/project")
})
