import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const dist = process.env.PI_TEST_DIST ?? process.argv[2]
assert.ok(dist, "Expected a Pi dist directory")
const load = path => import(pathToFileURL(resolve(dist, path)).href)
const { ToolExecutionComponent } = await load(
  "modes/interactive/components/tool-execution.js",
)
const { AssistantMessageComponent } = await load(
  "modes/interactive/components/assistant-message.js",
)
const { InteractiveMode } = await load("modes/interactive/interactive-mode.js")
const { CustomMessageComponent } = await load(
  "modes/interactive/components/custom-message.js",
)

const { createShellRenderers } = await load("core/tools/renderers/bash.js")
const { initTheme } = await load("modes/interactive/theme/theme.js")
const { visibleWidth, stripTerminalSequences } = await load(
  "../node_modules/@earendil-works/pi-tui/dist/index.js",
)
initTheme("dark")

const start = new Date(2026, 0, 2, 3, 4, 5).getTime()
const make = (name, renderer) =>
  new ToolExecutionComponent(
    name,
    "fixture",
    { path: "wide-界.md" },
    {},
    renderer,
    { requestRender() {}, terminal: { columns: 80 } },
    "/fixture",
  )
const strip = stripTerminalSequences
const clock = /03:04:05/u
const lines = (component, width) => component.render(width).map(strip)
const frame = (renderShell, label) => ({
  renderShell,
  label,
  renderCall: (_args, _theme, context) => {
    assert.equal(context.hostToolFrame, true)
    return { render: () => ["命 tool body"], invalidate() {} }
  },
  renderResult: (_result, { expanded }) => ({
    render: () => [expanded ? "Expanded tail" : "Collapsed tail"],
    invalidate() {},
  }),
})

for (const width of [42, 80, 107]) {
  test("adjacent default and self-framed tools separate at " + width, () => {
    const generic = make("read", frame("default", "Read"))
    const self = make("bash", frame("self", "Nushell"))
    generic.markExecutionStarted(start)
    generic.updateResult({ content: [], isError: false, durationMs: 600 })
    self.updateResult({
      content: [],
      isError: false,
      durationMs: 600,
      startedAt: start,
    })
    const first = lines(generic, width)
    const second = lines(self, width)
    const joined = [...first, ...second]
    assert.equal(first[0], "")
    assert.equal(second[0], "")
    assert.match(first[1], /^ ╭─ .*Read.*0\.6s.*03:04:05 ─╮$/u)
    assert.match(second[1], /^ ╭─ .*Nushell.*0\.6s.*03:04:05 ─╮$/u)
    assert.equal(visibleWidth(first[1]), width - 1)
    assert.equal(visibleWidth(second[1]), width - 1)
    assert.match(first.at(-1), /^ ╰─+╯$/u)
    assert.equal(joined[first.length], "")
    assert.ok(joined.every(row => visibleWidth(row) <= width))
    assert.equal(joined.filter(row => clock.test(row)).length, 2)
    assert.ok(joined.some(row => row.startsWith(" │  命 tool body")))
    const clockColumn = row =>
      visibleWidth(row.slice(0, row.indexOf("03:04:05")))
    const thought = lines(
      new AssistantMessageComponent(message, true),
      width,
    )[1]
    assert.equal(clockColumn(first[1]), width - 12)
    assert.equal(clockColumn(first[1]), clockColumn(thought))
  })
}

test("fallback and self-framed cards retain disclosure and hit targets", () => {
  const width = 65
  const card = make("fixture", frame("self", "Fixture"))
  card.updateResult({ content: [], isError: false, startedAt: start })
  const before = lines(card, width)
  assert.ok(before.some(line => line.includes("Collapsed tail")))
  const y = before.findIndex(line => line.includes("Collapsed tail"))
  const click = {
    type: "click",
    button: "left",
    x: 5,
    y,
    screenX: 5,
    screenY: y,
    height: before.length,
    width,
  }
  assert.equal(card.handleMouse({ ...click, y: 1 }), undefined)
  assert.ok(card.handleMouse(click)?.handled)
  const after = lines(card, width)
  assert.equal(after[1], before[1])
  assert.ok(after.some(line => line.includes("Expanded tail")))

  const fallback = make("unregistered", undefined)
  fallback.updateResult({
    content: [{ type: "text", text: "no recorded clock" }],
    isError: false,
  })
  const legacy = lines(fallback, width)
  assert.match(legacy[1], /^ ╭─ .*Unregistered/u)
  assert.doesNotMatch(legacy.join("\n"), /\d\d:\d\d:\d\d/u)
})

const message = {
  role: "assistant",
  content: [
    { type: "thinking", thinking: "Synthetic reasoning" },
    { type: "toolCall", id: "fixture", name: "read", arguments: {} },
  ],
  stopReason: "toolUse",
  timestamp: start,
}
test("collapsed thinking shares its own row with exactly one clock", () => {
  const component = new AssistantMessageComponent(message, true)
  InteractiveMode.prototype.attachMessageClock(component, start)
  const result = lines(component, 60)
  assert.equal(result[0], "")
  assert.match(result[1], /^    Thinking\.\.\. +03:04:05$/u)
  assert.equal(result.filter(row => clock.test(row)).length, 1)
  component.setHideThinkingBlock(false)
  const expanded = lines(component, 60)
  assert.match(expanded[1], /^    Thinking +03:04:05$/u)
  assert.ok(expanded.some(row => row.includes("Synthetic reasoning")))
})

test("comms rounds use a lighter labeled divider and keep the body", () => {
  const component = new CustomMessageComponent({
    role: "custom",
    customType: "manager-native-update",
    display: true,
    content: "Manager report body",
    timestamp: start,
  })
  const result = lines(component, 60)
  assert.equal(result[0], "")
  assert.match(result[1], /^    Comms round ─+ 03:04:05$/u)
  assert.ok(result.some(row => row.trim() === "Manager report body"))
  assert.ok(!result.some(row => row.includes("manager-native-update")))
})

test("prose and its clock share a row without removing the gap above", () => {
  const component = { render: () => ["", " Assistant prose"] }
  InteractiveMode.prototype.attachMessageClock(component, start)
  const result = lines(component, 60)
  assert.equal(result[0], "")
  assert.match(result[1], /^ Assistant prose +03:04:05 {4}$/u)
})

test("any renderer can supply a shared compact row; disclosure keeps its body", () => {
  const renderer = {
    ...frame("default", "Fixture"),
    summarize: () => ({ subject: "src/wide-界.md", detail: "+1 / -1" }),
    renderResult: (_result, { expanded }) => ({
      render: () => (expanded ? ["Expanded tail", "Row two", "Row three"] : []),
      invalidate() {},
    }),
  }
  const component = make("fixture", renderer)
  component.updateArgs({ path: "/fixture/src/wide-界.md" })
  component.updateResult({
    content: [],
    details: { diff: "--- a/file\n+++ b/file\n-before\n+after" },
    startedAt: start,
    durationMs: 100,
    isError: false,
  })
  for (const width of [52, 80, 107]) {
    const [gap, title, ...rest] = lines(component, width)
    assert.equal(gap, "")
    assert.equal(rest.length, 0)
    assert.match(title, /Fixture +src\/wide-界(?:\.md|\.…)/u)
    assert.match(title, /\+1 \/ -1/u)
    assert.match(title, /03:04:05$/u)
    assert.equal(visibleWidth(title), width - 4)
  }
  assert.ok(
    component.handleMouse({
      type: "click",
      button: "left",
      x: 5,
      y: 1,
      width: 80,
      height: 2,
    })?.handled,
  )
  const expanded = lines(component, 80)
  assert.match(expanded[1], /^ ╭─ .*Fixture/u)
  assert.match(expanded[2], /^ │ +│$/u)
  assert.ok(expanded.some(row => row.includes("Expanded tail")))
})

test("settled withheld shell results show their original status and disclose diagnostics", () => {
  for (const isError of [true, false]) {
    const component = make("bash", undefined)
    component.updateArgs({ command: "echo fixture", timeout: 12 })
    component.updateResult({
      content: [
        {
          type: "text",
          text:
            "Tool executed before result filtering. Original tool status: " +
            (isError ? "error" : "success") +
            ". Result content was withheld by classified workflow policy. Keep the full diagnostic.",
        },
      ],
      startedAt: start,
      durationMs: 200,
      isError,
    })
    const rows = lines(component, 107)
    assert.equal(rows.length, 2)
    assert.match(
      rows[1],
      isError
        ? /Output withheld · command failed/u
        : /Output withheld · command succeeded/u,
    )
    assert.match(rows[1], /03:04:05/u)
    component.setExpanded(true)
    assert.match(
      lines(component, 107).join("\n"),
      /Keep the full diagnostic\./u,
    )
  }
})

test("the shared frame pads the body in both preview and expanded cards", () => {
  const component = make("fixture", {
    ...frame("default", "Fixture"),
    renderResult: () => ({
      render: () => ["First result", "Second result"],
      invalidate() {},
    }),
  })
  component.updateResult({ content: [], isError: false, startedAt: start })
  const compact = lines(component, 80)
  assert.match(compact[2], /^ │ +│$/u)
  assert.match(compact[3], /tool body/u)
  assert.match(compact.at(-3), /Second result/u)
  assert.match(compact.at(-2), /^ │ +│$/u)
  component.setExpanded(true)
  const expanded = lines(component, 80)
  assert.match(expanded[2], /^ │ +│$/u)
  assert.match(expanded.at(-2), /^ │ +│$/u)
  assert.equal(expanded.length, compact.length)
})

test("shell Output has a blank line on both sides in either view", () => {
  const renderers = createShellRenderers("$ ")
  for (const expanded of [false, true]) {
    const result = renderers.renderResult(
      { content: [{ type: "text", text: "synthetic stdout" }] },
      { expanded, isPartial: false },
      undefined,
      { hostToolFrame: true, showImages: false, args: {}, state: {} },
    )
    const rows = lines(result, 80).map(row => row.trimEnd())
    const label = rows.findIndex(row => row === "── Output")
    assert.ok(label > 0)
    assert.equal(rows[label - 1], "")
    assert.equal(rows[label + 1], "")
    assert.equal(rows[label + 2], "synthetic stdout")
  }
})

const makeOpenAiThinking = titles =>
  new AssistantMessageComponent(
    {
      ...message,
      provider: "openai-codex",
      api: "openai-codex-responses",
      content: [
        {
          type: "thinking",
          thinking: titles.map(title => `**${title}**`).join("\n\n"),
        },
        { type: "text", text: "Synthetic final reply" },
      ],
    },
    true,
  )

test("collapsed OpenAI titles share a frame and match the next tool clock", () => {
  const titles = [
    "Designing level-bound API",
    "Choosing level binding",
    "Testing module-based macro binding",
  ]
  const component = makeOpenAiThinking(titles)
  InteractiveMode.prototype.attachMessageClock(component, start)
  const tool = make("bash", frame("self", "Nushell"))
  tool.markExecutionStarted(start)
  tool.updateResult({
    content: [],
    isError: false,
    durationMs: 600,
    startedAt: start,
  })
  for (const width of [42, 60, 80, 107]) {
    const rows = lines(component, width)
    assert.equal(rows[0], "")
    assert.match(rows[1], /^ ╭─ Thinking.*03:04:05 ─╮ $/u)
    assert.deepEqual(
      rows.slice(2, 5).map(row => row.split("│")[1].trim()),
      titles,
    )
    assert.match(rows[5], /^ ╰─+╯ $/u)
    assert.equal(rows[6], "")
    assert.match(rows[7], /Synthetic final reply/u)
    const toolHeader = lines(tool, width).find(row => row.includes("Nushell"))
    for (const header of [rows[1], toolHeader])
      assert.equal(
        visibleWidth(header.slice(0, header.indexOf("03:04:05"))),
        width - 12,
      )
    assert.equal(rows.filter(row => clock.test(row)).length, 1)
    assert.ok(rows.every(row => visibleWidth(row) <= width))
  }
})

test("single OpenAI title is inline when it fits and wraps intact when it doesn't", () => {
  const compact = lines(makeOpenAiThinking(["Checking dependencies"]), 60)
  assert.match(compact[1], /^ ╶─ Checking dependencies.*03:04:05 ─╴ $/u)
  assert.match(compact[3], /Synthetic final reply/u)

  const title = "Inspecting 界面 layout in a deliberately narrow terminal"
  const narrow = lines(makeOpenAiThinking([title]), 28)
  assert.match(narrow[1], /Thinking.*03:04:05/u)
  const body = narrow.filter(row => row.includes("│"))
  assert.ok(body.length > 1)
  assert.equal(body.map(row => row.split("│")[1].trim()).join(" "), title)
  assert.ok(narrow.every(row => visibleWidth(row) <= 28))
})

test("a detailed OpenAI summary and other providers still collapse", () => {
  for (const [provider, api, thinking] of [
    [
      "openai",
      "openai-responses",
      "**Reviewing input**\n\nSynthetic longer detail.",
    ],
    ["anthropic", "anthropic-messages", "**Reviewing input**"],
  ]) {
    const component = new AssistantMessageComponent(
      {
        ...message,
        provider,
        api,
        content: [{ type: "thinking", thinking }],
      },
      true,
    )
    assert.match(lines(component, 60)[1], /^    Thinking\.\.\. +03:04:05$/u)
  }
})
