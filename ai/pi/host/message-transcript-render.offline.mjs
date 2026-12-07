import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const dist = process.env.PI_TEST_DIST ?? process.argv[2]
assert.ok(dist, "Expected a Pi dist directory")
const load = path => import(pathToFileURL(resolve(dist, path)).href)
const { InteractiveMode } = await load("modes/interactive/interactive-mode.js")
const { UserMessageComponent } = await load(
  "modes/interactive/components/user-message.js",
)
const { initTheme } = await load("modes/interactive/theme/theme.js")
const { stripTerminalSequences: strip, visibleWidth } = await load(
  "../node_modules/@earendil-works/pi-tui/dist/index.js",
)
initTheme("dark")

const stamp = new Date(2026, 0, 2, 3, 4, 5).getTime()
const time = "03:04:05"

for (const width of [42, 60, 80, 107]) {
  test(
    "user message has one fill row above and below with a quiet clock at " +
      width,
    () => {
      const prompt = new UserMessageComponent("Short prompt")
      prompt.setTranscriptTime(stamp)
      const [before, heading, line, bottom, after] = prompt.render(width)
      assert.equal(before, "")
      assert.equal(after, "")
      assert.match(heading, /^\x1b\]133;A\x07/u)
      assert.match(line, /^\x1b\]133;B\x07\x1b\]133;C\x07/u)
      const text = strip(line)
      assert.match(strip(heading), /^▎ *$/u)
      assert.equal(strip(bottom).slice(1).trim(), "")
      assert.match(heading, /\x1b\[48;/u)
      assert.match(bottom, /\x1b\[48;/u)
      assert.match(text, /^▎ {3}Short prompt +03:04:05 {3}$/u)
      assert.equal(visibleWidth(text.slice(0, text.indexOf(time))), width - 12)
      assert.match(line, /\x1b\[48;/u)
    },
  )

  test(
    "long user messages preserve all text and clock exactly once at " + width,
    () => {
      const prompt = new UserMessageComponent("wide 界 ".repeat(40))
      const before = prompt.render(width).map(strip).join("\n")
      prompt.setTranscriptTime(stamp)
      const rendered = prompt.render(width)
      const rows = rendered.map(strip)
      const after = rows.join("\n")
      assert.equal(rows[1].slice(1).trim(), "")
      assert.equal(rows.at(-2).slice(1).trim(), "")
      assert.match(rendered[1], /\x1b\[48;/u)
      assert.match(rendered.at(-2), /\x1b\[48;/u)
      const metadata = rows.at(-3)
      assert.match(metadata, /^▎ +03:04:05 {3}$/u)
      assert.equal(
        visibleWidth(metadata.slice(0, metadata.indexOf(time))),
        width - 12,
      )
      assert.match(rendered.at(-4), /^\x1b\]133;B\x07\x1b\]133;C\x07/u)
      assert.equal(after.match(new RegExp(time, "gu"))?.length, 1)
      assert.equal(after.match(/界/gu)?.length, before.match(/界/gu)?.length)
      assert.equal(
        after.match(/wide/gu)?.length,
        before.match(/wide/gu)?.length,
      )
      assert.ok(after.split("\n").every(line => visibleWidth(line) <= width))
    },
  )
}

test("long first line leaves its clock with the reply instead of floating above it", () => {
  const body = ["", "x".repeat(60), "    Short final line"]
  const component = { render: () => body }
  InteractiveMode.prototype.attachMessageClock(component, stamp)
  const rows = component.render(60).map(strip)
  assert.equal(rows.length, body.length)
  assert.equal(rows[0], "")
  assert.equal(rows[1], body[1])
  assert.match(rows[2], /^    Short final line +03:04:05 {4}$/u)
})

test("if every prose line is full, a single clock follows the text", () => {
  const body = ["", "x".repeat(60), "y".repeat(60)]
  const component = { render: () => body }
  InteractiveMode.prototype.attachMessageClock(component, stamp)
  const rows = component.render(60).map(strip)
  assert.deepEqual(rows.slice(0, 3), body)
  assert.equal(rows[3], " ".repeat(48) + time)
})

test("a user message without a clock keeps two filled padding rows", () => {
  const prompt = new UserMessageComponent("First line\n\nSecond line")
  const rows = prompt.render(56)
  const text = rows.map(strip)
  assert.equal(text[0], "")
  assert.equal(text.at(-1), "")
  assert.equal(text[1].slice(1).trim(), "")
  assert.equal(text.at(-2).slice(1).trim(), "")
  assert.match(rows[1], /\x1b\[48;/u)
  assert.match(rows.at(-2), /\x1b\[48;/u)
  assert.ok(text.some(row => row.slice(1).trim() === "First line"))
  assert.ok(text.some(row => row.slice(1).trim() === "Second line"))
})

test("a long one-line message keeps every character and puts its clock below the body and inside the padding", () => {
  const width = 42
  const text = "A single longer user message."
  const prompt = new UserMessageComponent(text)
  prompt.setTranscriptTime(stamp)
  const rows = prompt.render(width).map(strip)
  assert.equal(rows[1].slice(1).trim(), "")
  assert.equal(rows[2].slice(1).trim(), text)
  assert.match(rows[3], /^▎ +03:04:05 {3}$/u)
  assert.equal(rows[4].slice(1).trim(), "")
  assert.equal(rows.filter(row => row.includes(time)).length, 1)
})
