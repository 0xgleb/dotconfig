import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { stripVTControlCharacters } from "node:util"
import { Effect } from "effect"

import {
  nushellTableWidthPrefix,
  nushellToolPreviewLines,
  resolveNushellPath as resolveNushellPathEffect,
  resolveNushellTableWidth,
} from "./core.ts"

const resolveNushellPath = (
  ...args: Parameters<typeof resolveNushellPathEffect>
) => Effect.runSync(resolveNushellPathEffect(...args))

test("the production preview prepares native Nushell colors off redraw", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const command =
    "let fixture = 'quoted value'\n$fixture | str length | math sum"
  const width = 30
  let ready = () => {}
  const prepared = new Promise<void>(resolve => {
    ready = resolve
  })
  const card = renderNushellCall(
    { command },
    {
      fg: (_color, text) => text,
      bold: String,
    },
    undefined,
    undefined,
    true,
    {},
    true,
    false,
    ready,
  )
  assert.ok(card.render(width).every(row => !row.includes("\u001b")))
  await Promise.race([
    prepared,
    new Promise<void>(resolve => setTimeout(resolve, 1000)),
  ])
  const rows = card.render(width)
  const tokenStyles = ["let", "'quoted value'", "$fixture"].map(token => {
    const row = rows.find(row => row.includes(token)) ?? ""
    const prefix = row.slice(0, row.indexOf(token))
    return /\u001b\[[0-9;]+m$/.exec(prefix)?.[0]
  })
  assert.ok(tokenStyles.every(Boolean), String(tokenStyles))
  assert.equal(new Set(tokenStyles).size, 3)
  // Pi paints the card background outside the call renderer. Verify that
  // native token styles cannot clear either background within a rendered row.
  for (const background of ["48;2;16;37;58", "48;2;40;21;45"]) {
    for (const row of rows) {
      const painted = `\u001b[${background}m${row}`
      const styles = [...painted.matchAll(/\u001b\[([0-9;]*)m/g)].map(
        match => match[1],
      )
      assert.equal(styles.shift(), background)
      for (const style of styles) {
        assert.ok(style !== undefined)
        assert.match(
          style,
          /^(?:1|22|23|24|25|27|28|29|3[0-7]|39|9[0-7])(?:;(?:1|22|23|24|25|27|28|29|3[0-7]|39|9[0-7]))*$/,
          "preview styling must not reset or repaint the card background",
        )
      }
    }
  }
  assert.deepEqual(
    rows
      .slice(1)
      .map(row => stripVTControlCharacters(row).trim())
      .filter(Boolean),
    ["let fixture = 'quoted value'", "$fixture", "| str length", "| math sum"],
  )
})

test(
  "a new owned card gets native colors ahead of restored history",
  { timeout: 5000 },
  async () => {
    const { renderNushellCall } = await import("./index.ts")
    const theme = { fg: (_color: string, text: string) => text, bold: String }
    const width = 60
    const repaintOrder: string[] = []
    const syntaxStyles = (rows: readonly string[]) =>
      new Set(
        rows.flatMap(row =>
          [...row.matchAll(/\u001b\[(?:[0-9]+;)*(3[1-7]|9[0-7])m/g)].map(
            match => match[1],
          ),
        ),
      )

    const draw = (command: string, owner: object, ready: () => void) =>
      renderNushellCall(
        { command },
        theme,
        undefined,
        undefined,
        false,
        owner,
        true,
        false,
        ready,
        true,
      )

    for (let index = 0; index < 18; index++) {
      const restored = draw("let restored = " + index, {}, () =>
        repaintOrder.push("history " + index),
      )
      restored.render(width)
    }

    let finish = () => {}
    const painted = new Promise<void>(resolve => {
      finish = resolve
    })
    const owner = {}
    const command = "let current = 'fresh value'\n$current | str length"
    // The host reconstructs render components as the same tool's result streams in.
    draw(command, owner, () => repaintOrder.push("obsolete component")).render(
      width,
    )
    const current = draw(command, owner, () => {
      if (repaintOrder.includes("current")) return
      repaintOrder.push("current")
      finish()
    })
    assert.equal(syntaxStyles(current.render(width)).size, 0)
    await painted
    assert.ok(!repaintOrder.includes("obsolete component"))
    assert.ok(new Set(repaintOrder).size <= 5, repaintOrder.join(", "))
    const result = current.render(width)
    assert.ok(syntaxStyles(result).size >= 3, JSON.stringify(result))
    assert.equal(
      result
        .map(stripVTControlCharacters)
        .find(row => row.includes("fresh value")),
      "let current = 'fresh value'",
    )
  },
)

test(
  "native syntax colors survive a restored tool result inside the managed frame",
  { timeout: 5000 },
  async () => {
    const entry = import.meta.resolve("@earendil-works/pi-coding-agent")
    const { ToolExecutionComponent } = await import(
      new URL("./modes/interactive/components/tool-execution.js", entry).href
    )
    const { initTheme } = await import(
      new URL("./modes/interactive/theme/theme.js", entry).href
    )
    const { default: register } = await import("./index.ts")
    initTheme("dark")
    let definition: unknown
    register({
      events: { on() {} },
      registerTool(tool: unknown) {
        definition = tool
      },
    } as unknown as Parameters<typeof register>[0])
    assert.ok(definition)

    const command = "let sample = 'native string'\n$sample | str length"
    let ready = () => {}
    const ui = { terminal: { columns: 70 }, requestRender: () => ready() }
    const card = new ToolExecutionComponent(
      "bash",
      "restored",
      { command },
      {},
      definition,
      ui,
      "/fixture",
    )
    card.updateResult({
      content: [{ type: "text", text: "13" }],
      isError: false,
      startedAt: new Date(2026, 0, 2, 3, 4, 5).getTime(),
      durationMs: 100,
    })
    const check = async (width: number) => {
      const repaint = new Promise<void>(resolve => {
        ready = resolve
      })
      card.render(width)
      await repaint
      card.setExpanded(true)
      const rows: string[] = card.render(width)
      const commandRow = rows.find(row => row.includes("'native string'"))
      assert.ok(commandRow)
      assert.match(commandRow, /\u001b\[(?:[0-9]+;)*32m'native string'/u)
      assert.match(
        stripVTControlCharacters(commandRow),
        /^ │  let sample = 'native string' +│$/u,
      )
      assert.equal(rows.filter(row => row.includes("03:04:05")).length, 1)
    }
    await check(70)
    await check(55)
  },
)

test("the rendered Nushell header is separated from the unbolded script", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = {
    fg: (color: string, text: string) => `${color}:${text}`,
    bold: (text: string) => `bold:${text}`,
  }
  let calls = 0
  const view = renderNushellCall({ command: "echo fixture" }, theme, script => {
    calls++
    assert.equal(script, "echo fixture")
    return "\u001b[32mecho\u001b[0m fixture"
  })
  const rows = view.render(42)
  const completed = renderNushellCall(
    { command: "echo fixture" },
    theme,
    () => undefined,
    () => "check",
  ).render(42)
  assert.match(completed[0] ?? "", /Nushell {3,}check $/u)
  const { visibleWidth } = await import("@earendil-works/pi-tui")
  assert.equal(visibleWidth(completed[0] ?? ""), 42)
  assert.match(completed[0] ?? "", /^ .*check $/u)
  assert.doesNotMatch(rows[0] ?? "", /check/u)
  view.render(42)
  view.render(43)
  assert.equal(calls, 1)
  const timed = renderNushellCall(
    { command: "echo fixture", timeout: 3 },
    theme,
    () => undefined,
  ).render(42)
  assert.deepEqual(timed.slice(-3), ["", " muted:timeout 3s ", ""])
  assert.equal(rows[1], "")
  assert.equal(
    rows[2],
    " \u001b[32mecho\u001b[22;23;24;25;27;28;29;39m fixture ",
  )
})

test("syntax-aware continuation rows retain highlighting", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const command = "echo fixture | str upcase"
  const rows = renderNushellCall({ command }, theme, script =>
    script
      .split("\n")
      .map(line => `\u001b[32m${line}\u001b[0m`)
      .join("\n"),
  ).render(18)
  assert.ok(rows.some(row => /\u001b\[32m *\| str upcase/u.test(row)))
  const clipped =
    renderNushellCall(
      { command: "echo abcdefghijklmnop" },
      theme,
      script => `\u001b[32m${script}\u001b[0m`,
    ).render(14)[2] ?? ""
  assert.match(clipped, /\u001b\[32m/)
  assert.doesNotMatch(clipped, /\u001b\[0m/)
})

test("identical literal and command rows keep their own colors", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const rows = renderNushellCall(
    { command: "print 'start\nls\nend'\nls" },
    { fg: (_color, text) => text, bold: String },
    () => "print 'start\n\u001b[32mls\u001b[39m\nend'\n\u001b[36mls\u001b[39m",
  ).render(80)
  assert.ok(rows.some(row => row.includes("\u001b[32mls")))
  assert.ok(rows.some(row => row.includes("\u001b[36mls")))
})

test("multiline literal rows retain the highlighter's string color", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const command = "^expect -c 'log_user 0\nspawn pi\nexpect eof'"
  const rows = renderNushellCall(
    { command },
    theme,
    script => script.replace("'log_user", "\u001b[32m'log_user") + "\u001b[0m",
  ).render(100)
  assert.ok(rows.some(row => row.includes("   \u001b[32mspawn pi")))
})

test("a long Expect spawn line wraps between plain arguments when collapsed", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const command =
    "^expect -c 'log_user 0\nspawn -noecho pi --offline --no-extensions --no-context-files\nexpect eof'"
  const rows = renderNushellCall({ command }, theme, () => undefined).render(32)
  assert.ok(rows.some(row => /^\s+--no-context-files\s*$/u.test(row)))
  assert.ok(!rows.some(row => row.includes("…")))
})

test("an Expect pattern/action block shows each handler when collapsed", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const command =
    "^expect -c 'log_user 0\nexpect { REVIEW_FIXTURE_DONE {} timeout {puts fixture-timeout; exit 3} eof {exit 4} }\nexpect eof'"
  const rows = renderNushellCall({ command }, theme, () => undefined).render(80)
  assert.ok(rows.some(row => row.trim() === "eof {exit 4}"))
  assert.ok(!rows.some(row => row.includes("…")))
})

test("the Expect conditional reflows without splitting its quoted operand", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const command = `^expect -c 'log_user 0
 if {![info exists expect_out(0,string)] || $expect_out(0,string) ne "Tool output: $state"} {exit 5}
expect eof'`
  const rows = renderNushellCall({ command }, theme, () => undefined).render(80)
  assert.ok(rows.some(row => row.includes('ne "Tool output: $state"')))
  assert.ok(!rows.some(row => row.includes("…")))
})

test("the actual-width statement layout retains highlighting", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const view = renderNushellCall(
    { command: "^echo alpha bravo charlie; print after" },
    theme,
    script =>
      script
        .split("\n")
        .map(line => `\u001b[32m${line}`)
        .join("\n"),
  )
  assert.ok(
    view
      .render(30)
      .some(row => row.includes("\u001b[32m^echo alpha bravo charlie;")),
  )
})

test("highlighting survives more than eight distinct resize layouts", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const statements = Array.from(
    { length: 12 },
    (_, index) => `^echo ${"x".repeat(20 + index)} end${index}; print after`,
  )
  const view = renderNushellCall(
    { command: statements.join("\n") },
    { fg: (_color, text) => text, bold: String },
    script =>
      script
        .split("\n")
        .map(line => `\u001b[32m${line}\u001b[39m`)
        .join("\n"),
  )
  for (let width = 33; width < 45; width++) {
    const rows = view.render(width)
    const intact = rows.filter(row => row.includes("^echo x"))
    assert.ok(intact.length > 0)
    for (const row of intact) {
      assert.ok(
        row.includes("\u001b[32m"),
        `missing color at width ${width}: ${row}`,
      )
    }
  }
})

test("resizing a transcript does not highlight width-sensitive cards synchronously", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const scripts: string[] = []
  const highlight = (script: string) => {
    scripts.push(script)
    return script
  }
  const resolveHighlight = new Map<number, () => void>()
  const highlights = Array.from(
    { length: 12 },
    (_, index) =>
      new Promise<void>(resolve => resolveHighlight.set(index, resolve)),
  )
  const cards = Array.from({ length: 12 }, (_, index) =>
    renderNushellCall(
      {
        command: `^echo card-${index} ${"argument ".repeat(9)}tail\nprint after`,
      },
      theme,
      highlight,
      undefined,
      true,
      {},
      true,
      false,
      () => resolveHighlight.get(index)?.(),
    ),
  )
  for (const card of cards) card.render(120)
  const beforeResize = scripts.length
  for (const card of cards) {
    assert.ok(card.render(72).length > 0)
    assert.ok(card.render(64).length > 0)
  }
  assert.equal(scripts.length, beforeResize)
  await Promise.all(highlights)
  assert.equal(scripts.length, beforeResize + cards.length)
  for (const card of cards)
    assert.ok(card.render(64).some(row => row.includes("tail")))
  assert.equal(scripts.length, beforeResize + cards.length)
})

test("streamed arguments are highlighted only once complete", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const state = {}
  const scripts: string[] = []
  const highlight = (script: string) => {
    scripts.push(script)
    return script
  }
  const args = { command: "echo streamed" }
  const partial = renderNushellCall(
    args,
    theme,
    highlight,
    undefined,
    false,
    state,
    false,
  )
  assert.ok(partial.render(80).some(row => row.includes(args.command)))
  assert.deepEqual(scripts, [])
  renderNushellCall(
    args,
    theme,
    highlight,
    undefined,
    false,
    state,
    true,
  ).render(80)
  assert.deepEqual(scripts, [args.command])
})

test("restored results format arguments even without the live completion flag", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const rows = renderNushellCall(
    { command: "echo restored" },
    { fg: (_color, text) => text, bold: String },
    script => `\u001b[32m${script}\u001b[39m`,
    undefined,
    false,
    {},
    false,
    false,
  ).render(80)
  assert.ok(rows.some(row => row.includes("\u001b[32mecho restored")))
})

test("disclosure changes reuse preparation for the same card and command", async () => {
  const { renderNushellCall } = await import("./index.ts")
  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const state = {}
  const scripts: string[] = []
  const highlight = (script: string) => {
    scripts.push(script)
    return script
  }
  for (const expanded of [false, true, false]) {
    renderNushellCall(
      { command: "echo cached" },
      theme,
      highlight,
      undefined,
      expanded,
      state,
    ).render(42)
  }
  renderNushellCall(
    { command: "echo changed" },
    theme,
    highlight,
    undefined,
    false,
    state,
  ).render(42)
  assert.deepEqual(scripts, ["echo cached", "echo changed"])
})

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")

test(
  "pinned Nuten fits a list to the preview pane, not the hook target",
  {
    skip: !["bin/nuten", "nuten.json"].every(path =>
      existsSync(join(homedir(), ".pi/agent", path)),
    ),
  },
  async () => {
    const { renderNushellCall } = await import("./index.ts")
    const items = Array.from({ length: 12 }, (_, index) => `item_${index + 1}`)
    const args = { command: `let values = [${items.join(" ")}]` }
    const view = renderNushellCall(
      args,
      { fg: (_color, text) => text, bold: String },
      () => undefined,
    )
    for (const [width, expectedRows] of [
      [120, 1],
      [70, 12],
      [120, 1],
    ] as const) {
      const rows = view.render(width)
      assert.equal(
        rows.filter(row => row.includes("item_")).length,
        expectedRows,
      )
      for (const item of items) assert.ok(rows.some(row => row.includes(item)))
    }
  },
)

test("command previews retain authored blank rows", () => {
  assert.deepEqual(
    nushellToolPreviewLines("let a = 1\n\n", undefined, 80).commandLines,
    ["let a = 1", "", ""],
  )
})

test("wide command previews stay on one line and timeout metadata is demoted", () => {
  const command = "^cargo test --workspace"
  const preview = nushellToolPreviewLines(command, 300, 80)

  assert.deepEqual(preview, {
    header: "󰆍 Nushell",
    commandLines: [command],
    timeoutLines: ["timeout 300s"],
  })
})

test("extremely narrow previews still honor the TUI width contract", () => {
  const lines = nushellToolPreviewLines(
    "abc",
    undefined,
    1,
    undefined,
    undefined,
    true,
  ).commandLines
  assert.deepEqual(lines, ["a", "b", "c"])
  assert.ok(lines.every(line => line.length <= 1))
})

test("Nushell table width follows the live Pi terminal instead of the piped 80-column fallback", () => {
  assert.equal(resolveNushellTableWidth(160, undefined, undefined), 160)
  assert.equal(resolveNushellTableWidth(undefined, 160, undefined), 154)
  assert.equal(resolveNushellTableWidth(undefined, undefined, 120), 114)
  assert.equal(resolveNushellTableWidth(undefined, undefined, undefined), 80)
  assert.equal(resolveNushellTableWidth(Number.NaN, 7, undefined), 1)
  assert.equal(
    nushellTableWidthPrefix(154),
    "$env.config.hooks.display_output = { table --width 154 }",
  )
})

test("execution uses the latest outer width from a streaming preview", async () => {
  const { default: register, renderNushellCall } = await import("./index.ts")
  let tool:
    Parameters<Parameters<typeof register>[0]["registerTool"]>[0] | undefined
  const host = {
    events: { on() {} },
    registerTool(definition: typeof tool) {
      tool = definition
    },
  } as unknown as Parameters<typeof register>[0]
  register(host)
  assert.ok(tool)

  const theme = { fg: (_color: string, text: string) => text, bold: String }
  const detail = "x".repeat(100)
  const args = { command: `[[detail]; ['${detail}']]` }
  renderNushellCall(args, theme, () => undefined).render(80)
  renderNushellCall(
    args,
    theme,
    () => undefined,
    undefined,
    false,
    {},
    false,
  ).render(120)
  const result = await tool.execute("fixture", args, undefined, undefined, {
    cwd: "/private/tmp",
    sessionManager: {
      getSessionId: () => "fixture",
      getSessionFile: () => undefined,
    },
  } as Parameters<typeof tool.execute>[4])
  assert.ok(
    result.content.some(
      item => item.type === "text" && item.text.includes(detail),
    ),
  )
})

test("the injected display hook renders a wide table in a piped Nushell process", () => {
  const detail = "x".repeat(100)
  const command = `${nushellTableWidthPrefix(120)}
[[detail]; ['${detail}']]`
  const result = spawnSync(
    resolveNushellPath(process.env.HOME),
    ["-c", command],
    {
      encoding: "utf8",
      env: { ...process.env, NO_COLOR: "1" },
    },
  )

  assert.equal(result.status, 0, result.stderr)
  const lines = result.stdout.trimEnd().split(/\r?\n/)
  // `table --width` is a maximum, not forced padding. This one-column fixture
  // naturally renders at 108 columns; the piped 80-column fallback truncates it.
  assert.equal(lines[0]?.length, 108)
  assert.ok(lines.some(line => line.includes(detail)))
})

test("the renderer changes presentation without rewriting executed command bytes", () => {
  assert.match(
    source,
    /createBashToolDefinition\(ctx\.cwd,[\s\S]*?\)\.execute\([\s\S]*?params,/,
  )
  assert.match(
    source,
    /literal newlines instead of separating them with semicolons/,
  )
  assert.match(
    source,
    /await new Promise<void>\(resolve => setImmediate\(resolve\)\)/,
  )
  assert.match(source, /latestNushellTuiWidth,[\s\S]*?process\.stdout\.columns/)
  assert.match(source, /process\.stdout\.columns/)
  assert.match(source, /process\.stderr\.columns/)
  assert.match(source, /commandPrefix: nushellTableWidthPrefix\(tableWidth\)/)
  assert.match(source, /createDirenvEnvironmentLoader/)
  assert.match(source, /await direnvLoader\.load/)
  assert.match(source, /spawnHook: context =>/)
  assert.match(source, /applyDirenvEnvironment\(context, exported\)/)
  assert.doesNotMatch(source, /commandPrefix:[^\n]*direnv/)
})
