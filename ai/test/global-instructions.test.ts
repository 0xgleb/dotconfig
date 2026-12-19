import assert from "node:assert/strict"
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"
import {
  FRONTMATTER,
  MAX_RULE_BYTES,
  splitMarkdownRules,
  writeGlobalInstructionsPlugin,
} from "../agy/split-global-instructions.mjs"

const root = fileURLToPath(new URL("../../", import.meta.url))
const globalPath = `${root}GLOBAL_AGENTS.md`
const home = readFileSync(`${root}home.nix`, "utf8")

test("cleanup preserves incomplete work and readiness uses local checks", () => {
  const rules = readFileSync(globalPath, "utf8").replace(/\s+/g, " ")
  assert.ok(rules.includes("Cleanup is a publication assignment"))
  assert.ok(
    rules.includes("Leave implementation repairs to a separate assignment"),
  )
  assert.ok(rules.includes("Never wait for remote CI"))
  assert.ok(rules.includes("Preserve merge protections"))
})

test("one non-autodiscovered global source replaces the two divergent global files", () => {
  assert.ok(lstatSync(globalPath).isFile())
  assert.equal(existsSync(`${root}ai/AGENTS.md`), false)
  assert.equal(existsSync(`${root}ai/pi/AGENTS.md`), false)
})

test("managed engineering harness entrypoints use the canonical source", () => {
  assert.ok(
    /globalInstructions =\s*config\.lib\.file\.mkOutOfStoreSymlink\s*"\$\{config.home.homeDirectory\}\/\.config\/GLOBAL_AGENTS\.md"/.test(
      home,
    ),
    "Canonical global source must be explicit in Home Manager",
  )
  for (const target of [
    ".claude/CLAUDE.md",
    ".cursor/AGENTS.md",
    ".cursor/CLAUDE.md",
    ".pi/agent/AGENTS.md",
  ]) {
    assert.ok(home.includes(`"${target}".source = globalInstructions;`), target)
    assert.ok(home.includes(`"${target}".force = true;`), target)
  }
})

test("Antigravity exposes GLOBAL_AGENTS.md via a split global plugin under the 24 KB per-file cap", () => {
  assert.ok(
    home.includes(
      '".gemini/config/plugins/global-instructions".source = agyGlobalInstructionsPlugin;',
    ),
  )
  assert.ok(
    home.includes('".gemini/config/plugins/global-instructions".force = true;'),
  )
  assert.equal(
    home.includes('".gemini/config/AGENTS.md".source = globalInstructions;'),
    false,
    "Direct AGENTS.md symlink silently truncates GLOBAL_AGENTS.md at Antigravity's 24,000-byte limit",
  )

  const outDir = mkdtempSync(path.join(tmpdir(), "agy-global-instructions-"))
  try {
    writeGlobalInstructionsPlugin(globalPath, outDir)
    const manifest = JSON.parse(
      readFileSync(path.join(outDir, "plugin.json"), "utf8"),
    )
    assert.equal(manifest.name, "global-instructions")
    assert.equal(typeof manifest.version, "string")

    const ruleFiles = readdirSync(path.join(outDir, "rules")).sort()
    assert.ok(
      ruleFiles.length >= 2,
      "GLOBAL_AGENTS.md must be split into chunks",
    )

    let reconstructed = ""
    for (const file of ruleFiles) {
      const content = readFileSync(path.join(outDir, "rules", file), "utf8")
      assert.ok(
        Buffer.byteLength(content, "utf8") <= MAX_RULE_BYTES,
        `${file} exceeds ${MAX_RULE_BYTES} bytes`,
      )
      assert.ok(
        content.startsWith(FRONTMATTER),
        `${file} must start with always_on frontmatter`,
      )
      reconstructed += content.slice(FRONTMATTER.length)
    }
    assert.equal(reconstructed, readFileSync(globalPath, "utf8"))
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
})

test("splitMarkdownRules splits on section boundaries and respects fenced code blocks", () => {
  const fmBytes = Buffer.byteLength(FRONTMATTER, "utf8")

  const empty = splitMarkdownRules("")
  assert.deepEqual(
    empty.map(rule => rule.content),
    [FRONTMATTER],
  )

  assert.throws(() => splitMarkdownRules("hi\n", fmBytes), /frontmatter size/)

  const sectionA = "## One\n\nBody one.\n\n"
  const sectionB = "## Two\n\nBody two.\n"
  const twoSections = splitMarkdownRules(
    sectionA + sectionB,
    fmBytes + Buffer.byteLength(sectionA, "utf8") + 5,
  )
  assert.deepEqual(
    twoSections.map(rule => rule.content),
    [FRONTMATTER + sectionA, FRONTMATTER + sectionB],
  )

  const prefix = "## Before\n\nIntro.\n\n"
  const fencedSection = [
    "## Fenced",
    "````md",
    "```sh",
    "## not a heading inside nested fence",
    "~~~",
    "## still inside 4-backtick fence",
    "```",
    "````",
    "~~~txt",
    "## inside tilde fence",
    "~~~",
    "",
  ].join("\n")
  const trailing = "## After\n\nTail.\n"
  const fencedLimit = fmBytes + Buffer.byteLength(fencedSection, "utf8") + 4
  const fencedSplit = splitMarkdownRules(
    prefix + fencedSection + trailing,
    fencedLimit,
  )
  assert.deepEqual(
    fencedSplit.map(rule => rule.content),
    [FRONTMATTER + prefix, FRONTMATTER + fencedSection, FRONTMATTER + trailing],
  )
})

test("splitMarkdownRules handles UTF-8 byte limits, oversized sections, and oversized lines", () => {
  const small = "# Title\n\nShort body.\n"
  const single = splitMarkdownRules(small)
  assert.deepEqual(single, [
    { filename: "01-global-instructions.md", content: FRONTMATTER + small },
  ])

  const limit = Buffer.byteLength(FRONTMATTER, "utf8") + 40
  const utf8Section =
    "## S\n" + "\u00e9".repeat(12) + "\n" + "\u00e9".repeat(12) + "\n"
  const splitUtf8 = splitMarkdownRules(utf8Section, limit)
  assert.ok(splitUtf8.length >= 2)
  let joined = ""
  for (const part of splitUtf8) {
    assert.ok(Buffer.byteLength(part.content, "utf8") <= limit)
    joined += part.content.slice(FRONTMATTER.length)
  }
  assert.equal(joined, utf8Section)

  assert.throws(
    () => splitMarkdownRules("x".repeat(50) + "\n", limit),
    /Single line/,
  )
})

test("Codex retains its independent research and administration instructions", () => {
  assert.ok(lstatSync(`${root}CODEX_AGENTS.md`).isFile())
  assert.match(
    home,
    /"\.codex\/AGENTS\.md"\.source =\s*config\.lib\.file\.mkOutOfStoreSymlink\s*"\$\{config.home.homeDirectory\}\/\.config\/CODEX_AGENTS\.md";/,
  )
})

test("repository CLAUDE instructions resolve to repository policy, not global policy", () => {
  assert.equal(
    realpathSync(`${root}CLAUDE.md`),
    realpathSync(`${root}AGENTS.md`),
  )
})
