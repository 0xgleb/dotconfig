import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

const dist = process.argv[2]
assert.ok(dist, "Expected a Pi dist directory")
const load = path => import(pathToFileURL(resolve(dist, path)).href)
const { InteractiveMode } = await load("modes/interactive/interactive-mode.js")
const { initTheme } = await load("modes/interactive/theme/theme.js")
initTheme("dark")

for (const width of [60, 107]) {
  test(`only the first text row reserves clock space at ${width} columns`, () => {
    const paint = text => `\x1b[48;5;17m${text.padEnd(width)}\x1b[49m`
    const lines = [
      paint(""),
      paint("x".repeat(width)),
      paint("y".repeat(width)),
      paint(""),
      paint("tail"),
    ]
    const component = {
      render: columns => {
        assert.equal(columns, width)
        return lines
      },
    }
    InteractiveMode.prototype.attachMessageClock(
      component,
      new Date(2026, 0, 2, 3, 4, 5).getTime(),
    )
    const actual = component.render(width)
    const strip = row => row.replace(/\x1b\[[\d;]*m/gu, "")
    assert.equal(actual[0], lines[0])
    assert.match(actual[1], /03:04:05.*\x1b\[(?:49|0)m/u)
    assert.equal(strip(actual[1]).length, width)
    assert.equal(
      strip(actual[1]).replace(/ *03:04:05 $/u, "") +
        strip(actual[2]).trimEnd(),
      "x".repeat(width),
    )
    assert.match(actual[2], /^\x1b\[48;5;17mx+ +\x1b\[49m\x1b\[0m$/u)
    assert.equal(strip(actual[2]).length, width)
    assert.deepEqual(actual.slice(3), lines.slice(2))
  })
}
