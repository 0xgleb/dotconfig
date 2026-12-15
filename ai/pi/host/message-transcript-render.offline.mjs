import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const dist = process.argv[2]
assert.ok(dist, "Expected a Pi dist directory")
const load = path => import(pathToFileURL(resolve(dist, path)).href)
const { InteractiveMode } = await load("modes/interactive/interactive-mode.js")
const { UserMessageComponent } = await load(
  "modes/interactive/components/user-message.js",
)
const { initTheme } = await load("modes/interactive/theme/theme.js")
initTheme("dark")

for (const width of [60, 107]) {
  test(`message clock uses its frame without changing the body at ${width} columns`, () => {
    const paint = text => `\x1b[48;5;17m${text.padEnd(width)}\x1b[49m`
    const lines = [paint(""), paint("x".repeat(width)), paint("tail")]
    const component = {
      render: columns => {
        assert.equal(columns, width)
        return lines
      },
    }
    InteractiveMode.prototype.attachMessageClock(
      component,
      new Date(2026, 0, 2, 3, 4, 5).getTime(),
      true,
    )
    const actual = component.render(width)
    assert.deepEqual(actual.slice(0, 2), lines.slice(0, 2))
    assert.match(actual[2], /tail +.*03:04:05.*\x1b\[49m$/u)
  })

  test(`real prompt preserves shell markers and wide text at ${width} columns`, () => {
    const prompt = new UserMessageComponent("wide 界 ".repeat(40))
    const before = [...prompt.render(width)]
    InteractiveMode.prototype.attachMessageClock(
      prompt,
      new Date(2026, 0, 2, 3, 4, 5).getTime(),
      true,
    )
    const after = prompt.render(width)
    assert.equal(after.length, before.length)
    assert.match(after[0], /^\x1b\]133;A\x07/u)
    assert.match(after.at(-1), /^\x1b\]133;B\x07/u)
    assert.equal(after.filter(line => line.includes("03:04:05")).length, 1)
    const short = new UserMessageComponent("How is Telegram?")
    InteractiveMode.prototype.attachMessageClock(
      short,
      new Date(2026, 0, 2, 3, 4, 5).getTime(),
      true,
    )
    assert.ok(
      short
        .render(width)
        .some(line => /How is Telegram\?.*03:04:05/u.test(line)),
    )
    const reply = { render: () => ["Ready"] }
    InteractiveMode.prototype.attachMessageClock(
      reply,
      new Date(2026, 0, 2, 3, 4, 5).getTime(),
    )
    assert.equal(reply.render(width).length, 1)
    assert.match(reply.render(width)[0], /Ready.*03:04:05/u)
  })
}
