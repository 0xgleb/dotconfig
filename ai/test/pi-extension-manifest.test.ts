import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const manifest = JSON.parse(
  readFileSync(
    new URL("../pi/extensions/package.json", import.meta.url),
    "utf8",
  ),
)
const extensions: unknown = manifest.pi?.extensions

const footer = JSON.parse(
  readFileSync(new URL("../pi/footer.settings.json", import.meta.url), "utf8"),
)

test("managed footer renders one row of values without duplicate status text", () => {
  assert.equal(footer.iconMode, "nerd")
  assert.equal(footer.extensionStatusRow.enabled, false)
  assert.equal(footer.separator, "space")
  assert.deepEqual(
    footer.lines[0].flatMap(
      (widget: { type: string; options?: { text?: string } }, index: number) =>
        widget.type === "separator" ? [[index, widget.options?.text]] : [],
    ),
    [
      [0, " "],
      [2, "  "],
      [7, "  "],
      [10, " "],
    ],
  )
  for (const widget of footer.lines[0].filter(
    (widget: { type: string }) => widget.type !== "separator",
  )) {
    assert.equal(widget.options?.bg, undefined, widget.type)
    if (widget.type !== "flex-separator") {
      assert.equal(widget.options?.fg, "pi:muted", widget.type)
    }
  }
  assert.deepEqual(
    footer.lines.map((line: { type: string }[]) =>
      line
        .filter(widget => widget.type !== "separator")
        .map(widget => widget.type),
    ),
    [
      [
        "cwd",
        "git-branch",
        "flex-separator",
        "external-status",
        "context-bar",
        "model",
        "thinking-level",
      ],
    ],
  )
  assert.equal(footer.lines[0][6].options.contextBarMode, "short-window")
  assert.equal(footer.lines[0][5].options.externalStatusKey, "pi-questions")
  assert.equal(footer.lines[0][5].options.hideWhenEmpty, true)
  assert.equal(footer.lines[0][5].options.trimValue, "awaiting:".length)
  for (const key of [
    "pi-questions",
    "activity-phase",
    "auto-reload",
    "browser-control",
    "continuation-pause",
    "disk-pressure",
    "issue-tasks",
    "owner-allowance",
  ]) {
    assert.ok(footer.extensionStatusRow.hiddenKeys.includes(key), key)
  }
})

test("managed Pi package loads coordination extensions in normal sessions", () => {
  assert.ok(Array.isArray(extensions))
  assert.equal(extensions.includes("./activity-status/index.ts"), true)
  assert.equal(extensions.includes("./agent-registry/index.ts"), true)
  assert.equal(extensions.includes("./write-result-inspector/index.ts"), true)
  assert.equal(extensions.includes("./btw/index.ts"), true)
  assert.equal(extensions.includes("./lsp/index.ts"), true)
  assert.equal(extensions.includes("./nushell-default/index.ts"), true)
  assert.equal(extensions.includes("./safe-compaction/index.ts"), true)
  assert.equal(extensions.includes("./classified-workflows/main.ts"), true)
  assert.equal(extensions.includes("./usage-governor/index.ts"), true)
})
