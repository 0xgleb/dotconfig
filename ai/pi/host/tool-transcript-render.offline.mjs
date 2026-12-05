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

test("a full final tool row falls back to a populated in-card row with room", () => {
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
        render: () => [paint("Result"), paint(full), paint("")],
        invalidate() {},
      }),
    },
    { requestRender() {}, terminal: { columns: width } },
    "/fixture",
  )
  component.updateResult({ content: [], isError: false })
  const baseline = [...component.render(width)]
  component.markExecutionStarted(new Date(2026, 0, 2, 3, 4, 5).getTime())
  const expected = [...baseline]
  const row = baseline.indexOf(paint("Result"))
  assert.ok(row >= 0)
  const actual = component.render(width)
  assert.match(actual[row], /03:04:05.*\x1b\[49m$/u)
  expected[row] = `Result${" ".repeat(45)}03:04:05 `
  assert.deepEqual(actual.map(strip), expected.map(strip))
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
    const expected = [...baseline[index]]
    expected[row] = `${tail.padEnd(51)}03:04:05 `
    assert.deepEqual(clocked[index], expected)
  }
})
