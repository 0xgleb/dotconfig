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

for (const width of [42, 60, 107]) {
  test(
    "user message has a quiet surface, a You label and a stable clock at " +
      width,
    () => {
      const prompt = new UserMessageComponent("Short prompt")
      prompt.setTranscriptTime(stamp)
      const [before, heading, line, after] = prompt.render(width)
      assert.equal(before, "")
      assert.equal(after, "")
      assert.match(heading, /^\x1b\]133;A\x07/u)
      assert.match(line, /^\x1b\]133;B\x07\x1b\]133;C\x07/u)
      const text = strip(heading)
      assert.match(text, /^    You +03:04:05 {3}$/u)
      assert.match(strip(line), /^    Short prompt/u)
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
      const after = prompt.render(width).map(strip).join("\n")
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
