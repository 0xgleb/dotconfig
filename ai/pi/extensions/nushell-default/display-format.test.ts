import assert from "node:assert/strict"
import test from "node:test"
import { stripVTControlCharacters } from "node:util"
import { nushellToolPreviewLines } from "./core.ts"
import { breakAtNushellBoundaries } from "./display-boundaries.ts"
import { formatCommandForDisplay } from "./display-format.ts"

test("reflows surrounding Nushell without altering a multiline Expect literal", () => {
  const literal =
    "'log_user 0\n  spawn -noecho pi --offline --no-session\nexpect eof'"
  const command = `let mode = 'fixture'\nwith-env { MODE: $mode } {\n  ^expect -c ${literal}\n}\n^printf fixture alpha bravo charlie`
  const preview = breakAtNushellBoundaries(command, 24)
  const multiline = `let mode = ("fixture")\nwith-env {\n  MODE: $mode\n} {\n  ^expect -c ${literal}\n}`
  assert.match(breakAtNushellBoundaries(multiline, 107), /\)\n\nwith-env/u)
  assert.ok(preview.includes(literal))
  assert.match(preview, /'fixture'\n\nwith-env/u)
  assert.match(preview, /\n}\n\n\(\^printf\n  fixture/)
  assert.equal(
    breakAtNushellBoundaries(command, 200),
    command
      .replace("\nwith-env", "\n\nwith-env")
      .replace("\n}\n^printf", "\n}\n\n^printf"),
  )
})

test("preserves multiline raw strings containing ordinary quotes", () => {
  const raw =
    "print r#'alpha\n^printf fixture alpha bravo charlie\nomega ' tail'#"
  assert.equal(breakAtNushellBoundaries(raw, 24), raw)
})

test("reflows a plain pipeline inside a multiline script", () => {
  assert.equal(
    breakAtNushellBoundaries("echo ok\nls | where type == file | get name", 24),
    "echo ok\n\nls\n  | where type == file\n  | get name",
  )
})

test("reflows plain Node arguments before independent statements", () => {
  const command = [
    "node --import ./ai/test/pi14-host-test-support.mjs --experimental-strip-types --test ai/test/pi-telegram-config.test.ts",
    "but diff ai/pi.settings.json",
    "but diff ai/pi/extensions/classified-workflows/main.ts",
    "but diff ai/test/pi-telegram-config.test.ts",
  ].join("\n")
  assert.equal(
    breakAtNushellBoundaries(command, 105),
    command.replace(/^(node) (.*)$/mu, (_, head, args: string) =>
      [`(${head}`, ...args.split(" ").map(arg => `  ${arg}`), ")", ""].join(
        "\n",
      ),
    ),
  )
})

test("a tab-indented pipeline reflows using terminal columns", () => {
  assert.match(
    breakAtNushellBoundaries("print before\n\tprint one | str length", 24),
    /\tprint one\n\t  \| str length/u,
  )
})

test("expands external arguments before the next pipeline stage", () => {
  assert.equal(
    breakAtNushellBoundaries(
      "^printf fixture alpha bravo charlie | str length",
      24,
    ),
    "(^printf\n  fixture\n  alpha\n  bravo\n  charlie\n)\n  | str length",
  )
})

test("reflows a pipeline whose wide characters exceed the pane", () => {
  const command = 'echo "界界界界界界界界界界界界" | str length'
  assert.equal(
    breakAtNushellBoundaries(command, 40),
    'echo "界界界界界界界界界界界界"\n  | str length',
  )
})

test("reflows a long loop list inside an authored multiline script", () => {
  const script =
    'for p in ["first long path" "second long path"] {\n  print $p\n}'
  assert.equal(
    breakAtNushellBoundaries(script, 28),
    'for p in [\n  "first long path"\n  "second long path"\n] {\n  print $p\n}',
  )
})

test("narrow panes reflow a list with Nuten's inline commas", () => {
  const script =
    'for p in ["first long path", "second long path"] {\n  print $p\n}'
  assert.equal(
    breakAtNushellBoundaries(script, 28),
    'for p in [\n  "first long path",\n  "second long path"\n] {\n  print $p\n}',
  )
})

test("expands a simple braced if inside a multiline loop", () => {
  const script =
    'for p in [one two] {\n  if true { print "long message"; print $p }\n}'
  assert.equal(
    breakAtNushellBoundaries(script, 28),
    'for p in [one two] {\n  if true {\n    print "long message";\n    print $p\n  }\n}',
  )
})

test("reflows a parenthesized condition and a closure within authored nesting", () => {
  const script =
    'for p in [one two] {\n  if ($p == "one") { print "long message"; print $p }\n  ls | where {|row| $row.name =~ "long-pattern" }\n}'
  assert.equal(
    breakAtNushellBoundaries(script, 36),
    'for p in [one two] {\n  if ($p == "one") {\n    print "long message";\n    print $p\n  }\n\n  ls | where {|row|\n    $row.name =~ "long-pattern"\n  }\n}',
  )
})

test("formats multiline previews and preserves the original on formatter failure", () => {
  const script =
    "for w in [42 140] {\n  with-env {MODE: 'fixture'} {\n    print $w\n  }\n}"
  const formatted = script.replace("MODE:", "MODE: ")
  assert.equal(
    formatCommandForDisplay(script, () => formatted),
    formatted,
  )
  assert.equal(
    formatCommandForDisplay(script, () => undefined),
    script,
  )
})

test("formats nested Nushell for display and falls back to exact input", () => {
  const raw =
    'with-env {MODE: "fixture"} { [1 2] | each {|x| $x + 1 }; assert true }'
  const formatted =
    'with-env { MODE: "fixture" } {\n  [1 2] | each {|x| $x + 1 }\n  assert true\n}'
  assert.equal(
    formatCommandForDisplay(raw, input => {
      assert.equal(input, raw)
      return formatted
    }),
    formatted,
  )
  assert.equal(
    formatCommandForDisplay(raw, () => undefined),
    raw,
  )
})

test("quoted GraphQL punctuation survives preview preprocessing", () => {
  const query = '"query { repository { name } }; | literal"'
  const command = `gh api graphql -f query=${query}`
  assert.equal(
    breakAtNushellBoundaries(`${command} | get data`, 32),
    `${command}\n  | get data`,
  )
})

test("expanded previews retain every character of a long quoted literal", () => {
  const raw = 'gh api graphql -f query="a  long literal with 界 and spaces"'
  const { commandLines } = nushellToolPreviewLines(
    raw,
    undefined,
    13,
    undefined,
    undefined,
    true,
  )
  assert.equal(commandLines.map(stripVTControlCharacters).join(""), raw)
})

test("expanded large plain literals retain spaces at every continuation boundary", () => {
  const raw = `echo "${"alpha  ".repeat(15_000)}tail"`
  const started = performance.now()
  const { commandLines } = nushellToolPreviewLines(
    raw,
    undefined,
    40,
    undefined,
    undefined,
    true,
  )
  assert.equal(commandLines.join(""), raw)
  assert.ok(commandLines.every(line => line.length <= 40))
  assert.ok(
    performance.now() - started < 2_000,
    "large previews must not stall rendering",
  )
})

test("expanded hyperlink previews keep links and spaces across continuation rows", () => {
  const raw = `echo "${"界 e\u0301  ".repeat(100)}tail"`
  const open = "\u001b]8;;https://example.com\u001b\\"
  const close = "\u001b]8;;\u001b\\"
  const { commandLines } = nushellToolPreviewLines(
    raw,
    undefined,
    40,
    undefined,
    line => open + line + close,
    true,
  )
  assert.equal(commandLines.map(stripVTControlCharacters).join(""), raw)
  assert.ok(
    commandLines.every(line => line.startsWith(open) && line.endsWith(close)),
  )
})

test("expanded previews retain a positional marker at the end of a wrapped command", () => {
  const raw = "echo " + "x".repeat(75)
  const marker = "\u001b_fixture\u001b\\"
  const { commandLines } = nushellToolPreviewLines(
    raw,
    undefined,
    40,
    undefined,
    line => line + marker,
    true,
  )
  assert.equal(commandLines.length, 2)
  assert.equal(commandLines.join(""), raw + marker)
})

test("expanded styled Unicode previews preserve graphemes and spaces", () => {
  const raw = `echo "${"界 e\u0301  ".repeat(10_000)}tail"`
  const started = performance.now()
  const { commandLines } = nushellToolPreviewLines(
    raw,
    undefined,
    9,
    undefined,
    line => `\u001b[32m${line}\u001b[39m`,
    true,
  )
  assert.equal(commandLines.map(stripVTControlCharacters).join(""), raw)
  assert.ok(commandLines.every(line => line.startsWith("\u001b[32m")))
  assert.ok(performance.now() - started < 2_000)
})

test("an oversized GraphQL literal does not introduce continuation rows", () => {
  const command = `gh api graphql -f query="${"fragment with spaces ".repeat(8)}"`
  const { commandLines } = nushellToolPreviewLines(command, undefined, 42)
  assert.equal(commandLines.length, 1)
  assert.match(stripVTControlCharacters(commandLines[0] ?? ""), /…\s*$/u)
})

test("long where closures preserve their parameter header and block indentation", () => {
  const command = 'ls | where {|row| $row.name =~ "long-pattern" }'
  assert.equal(
    breakAtNushellBoundaries(command, 16),
    'ls\n  | where {|row|\n    $row.name =~ "long-pattern"\n  }',
  )
})

test("expanding a closure keeps a pipeline header that already fits", () => {
  const command =
    '$source | lines | enumerate | where {|row| $row.item =~ "long-pattern" }'
  assert.equal(
    breakAtNushellBoundaries(command, 50),
    '$source | lines | enumerate | where {|row|\n  $row.item =~ "long-pattern"\n}',
  )
})

test("a closed block separates an independent statement, not its next pipeline stage", () => {
  const block = 'ls | where {|row| $row.name =~ "long-pattern" }'
  const formatted = breakAtNushellBoundaries(`${block}; print done`, 16)
  assert.match(formatted, /\n  \};\n\nprint done$/u)
  assert.match(
    breakAtNushellBoundaries(`${block} | length`, 16),
    /\n  \}\n  \| length$/u,
  )
})

test("blank rows surround a continued pipeline only at statement boundaries", () => {
  assert.equal(
    breakAtNushellBoundaries(
      "print before; ls | get name | str upcase; print after",
      20,
    ),
    "print before;\n\nls\n  | get name\n  | str upcase;\n\nprint after",
  )
})

test("long external arguments are separated from neighboring statements", () => {
  assert.equal(
    breakAtNushellBoundaries(
      "print before; ^echo alpha bravo charlie; print after",
      20,
    ),
    "print before;\n\n(^echo\n  alpha\n  bravo\n  charlie\n);\n\nprint after",
  )
})

test("long external flags and quoted arguments reflow without splitting literals", () => {
  assert.equal(
    breakAtNushellBoundaries(
      'gh issue list --search "one two" --json number,title',
      25,
    ),
    '(gh\n  issue\n  list\n  --search\n  "one two"\n  --json\n  number,title\n)',
  )
})

test("a long simple external invocation uses Nushell multiline arguments", () => {
  assert.equal(
    breakAtNushellBoundaries("^printf fixture alpha bravo charlie", 24),
    "(^printf\n  fixture\n  alpha\n  bravo\n  charlie\n)",
  )
})

test("quoted regex escapes do not hide the real pipeline boundary", () => {
  const command = String.raw`ls | where name =~ '^foo\.[ab|c];{2}$'`
  assert.equal(
    breakAtNushellBoundaries(command, 20),
    String.raw`ls
  | where name =~ '^foo\.[ab|c];{2}$'`,
  )
})

test("unchanged formatter output uses Nushell boundaries when it does not fit", () => {
  const raw =
    'with-env {MODE: "fixture"} { [1 2 3 4] | each {|x| $x + 100 }; assert true; print "fixture done" }'
  const { commandLines } = nushellToolPreviewLines(raw, undefined, 45)
  assert.ok(commandLines.some(line => line.trim() === "assert true;"))
  assert.ok(commandLines.some(line => line.trim() === "}"))
  assert.ok(commandLines.every(line => line.length <= 45))
  const wide = nushellToolPreviewLines(raw, undefined, 140)
  assert.equal(wide.header, "󰆍 Nushell")
  assert.deepEqual(wide.commandLines, [raw])
})

test("puts a blank line after a reflowed pipeline before the next statement", () => {
  const script = 'echo "a long fixture" | str length | into string\nprint done'
  assert.equal(
    breakAtNushellBoundaries(script, 26),
    'echo "a long fixture"\n  | str length\n  | into string\n\nprint done',
  )
})

test("separates an already wrapped pipeline but not its stages", () => {
  const script = "[a b]\n  | str join\n  | str length\nprint done"
  assert.equal(
    breakAtNushellBoundaries(script, 80),
    "[a b]\n  | str join\n  | str length\n\nprint done",
  )
})
