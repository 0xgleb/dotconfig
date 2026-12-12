import assert from "node:assert/strict"
import { resolve } from "node:path"
import test from "node:test"
import { pathToFileURL } from "node:url"

// Pass the patched Pi package's pi-monorepo/dist directory.
const dist = process.argv[2]
assert.ok(dist, "Expected a Pi dist directory")
const load = path => import(pathToFileURL(resolve(dist, path)).href)
const { ToolExecutionComponent } = await load(
  "modes/interactive/components/tool-execution.js",
)
const { initTheme } = await load("modes/interactive/theme/theme.js")
initTheme("dark")

const strip = row => row.replace(/\x1b\[[\d;]*m/gu, "")

for (const width of [60, 107]) {
  test(`generic tool clock occupies the existing painted footer at ${width} columns`, () => {
    const component = new ToolExecutionComponent(
      "fixture",
      "fixture-no-duration",
      {},
      {},
      {
        renderCall: () => ({
          render: () => ["edit fixture.rs"],
          invalidate() {},
        }),
        renderResult: () => ({ render: () => ["+2 / -4"], invalidate() {} }),
      },
      { requestRender() {}, terminal: { columns: width } },
      "/fixture",
    )
    component.updateResult({ content: [], isError: false })
    const baseline = [...component.render(width)]
    component.markExecutionStarted(new Date(2026, 0, 2, 3, 4, 5).getTime())
    const actual = component.render(width)
    assert.deepEqual(actual.slice(0, -1), baseline.slice(0, -1))
    assert.match(actual.at(-1), /03:04:05.*\x1b\[49m$/u)
    assert.equal(strip(actual.at(-1)), `${" ".repeat(width - 9)}03:04:05 `)
  })
}

for (const width of [60, 107]) {
  test(`generic tool shares the existing duration footer at ${width} columns`, () => {
    const component = new ToolExecutionComponent(
      "fixture",
      "fixture-timed",
      {},
      {},
      {
        renderCall: () => ({
          render: () => ["▣ Nushell    ✓"],
          invalidate() {},
        }),
        renderResult: (_result, { expanded }) => ({
          render: () => [expanded ? "Full output" : "Preview", "", duration],
          invalidate() {},
        }),
      },
      { requestRender() {}, terminal: { columns: width } },
      "/fixture",
    )
    let duration = "Took 0.6s"
    for (const [expanded, durationMs, footerText] of [
      [false, 600, "Took 0.6s"],
      [true, 3_723_000, "Took 1h 2m 3s"],
    ]) {
      duration = footerText
      component.updateResult({ content: [], isError: false, durationMs })
      component.setExpanded(expanded)
      const baseline = [...component.render(width)]
      const footer = baseline.findIndex(row => strip(row).trim() === duration)
      assert.ok(footer > 0)
      component.markExecutionStarted(new Date(2026, 0, 2, 3, 4, 5).getTime())
      const actual = component.render(width)
      assert.equal(actual.length, baseline.length)
      assert.deepEqual(actual.slice(0, footer), baseline.slice(0, footer))
      assert.equal(
        strip(actual[footer]).trim().replace(/ +/gu, " "),
        `${duration} 03:04:05`,
      )
      assert.match(actual[footer], /03:04:05.*\x1b\[49m$/u)
      assert.deepEqual(actual.slice(footer + 1), baseline.slice(footer + 1))
      component.startedAt = undefined
    }
  })
}

test("full tool output stays unchanged beneath the frame clock", () => {
  const width = 60
  const full = "x".repeat(width)
  const paint = text => `\x1b[48;5;17m${text.padEnd(width)}\x1b[49m`
  const component = new ToolExecutionComponent(
    "fixture",
    "fixture-full",
    {},
    {},
    {
      renderShell: "self",
      renderCall: () => ({
        render: () => [paint("Fixture ✓")],
        invalidate() {},
      }),
      renderResult: () => ({
        render: () => [paint("Result"), paint(full)],
        invalidate() {},
      }),
    },
    { requestRender() {}, terminal: { columns: width } },
    "/fixture",
  )
  component.updateResult({ content: [], isError: false })
  const baseline = [...component.render(width)]
  component.markExecutionStarted(new Date(2026, 0, 2, 3, 4, 5).getTime())
  const actual = component.render(width)
  assert.equal(actual.length, baseline.length)
  assert.deepEqual(actual.slice(0, -2), baseline.slice(0, -2))
  assert.match(strip(actual.at(-2)), /^Result +03:04:05 $/u)
  assert.match(actual.at(-2), /03:04:05.*\x1b\[49m$/u)
  assert.equal(actual.at(-1), baseline.at(-1))
})

test("unpainted tool cards retain layout and show the same clock in both disclosure states", () => {
  const render = startedAt => {
    const component = new ToolExecutionComponent(
      "fixture",
      "fixture-1",
      {},
      {},
      {
        renderShell: "self",
        renderCall: () => ({
          render: () => ["Fixture      ✓"],
          invalidate() {},
        }),
        renderResult: (_result, { expanded }) => ({
          render: () => [expanded ? "Expanded tail" : "Collapsed tail", ""],
          invalidate() {},
        }),
      },
      { requestRender() {}, terminal: { columns: 60 } },
      "/fixture",
    )
    component.markExecutionStarted(startedAt)
    component.updateResult({ content: [], isError: false })
    return [false, true].map(expanded => {
      component.setExpanded(expanded)
      return component.render(60).map(strip)
    })
  }
  const baseline = render(undefined)
  const clocked = render(new Date(2026, 0, 2, 3, 4, 5).getTime())
  for (const [index, tail] of ["Collapsed tail", "Expanded tail"].entries()) {
    const row = baseline[index].indexOf(tail)
    assert.ok(row >= 0)
    assert.ok(baseline[index].includes("Fixture      ✓"))
    assert.deepEqual(clocked[index].slice(0, -1), baseline[index].slice(0, -1))
    assert.equal(clocked[index].at(-1), `${" ".repeat(51)}03:04:05 `)
  }
})
