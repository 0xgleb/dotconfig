import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import test from "node:test"

const skillUrl = (name: string) =>
  new URL(`../skills/${name}/SKILL.md`, import.meta.url)
const readRules = (key: string): string =>
  readFileSync(new URL(`../rules/${key}.md`, import.meta.url), "utf8")

const approvedRules = [
  "defensive-programming",
  "architecture-direction",
  "quantitative-research",
] as const

const index = readRules("index")
const reviewCore = readFileSync(skillUrl("review-core"), "utf8")

test("implementation, panel and standalone inspectors share one rule index", () => {
  const ruleFiles = readdirSync(new URL("../rules/", import.meta.url))
    .filter(name => name.endsWith(".md") && name !== "index.md")
    .map(name => name.replace(/\.md$/, ""))
    .sort()
  const entries = [...index.matchAll(/^\| ([a-z][a-z-]*) +\|/gm)]
    .map(entry => entry[1]!)
    .sort()
  assert.deepEqual(entries, ruleFiles)
  for (const key of ruleFiles) {
    const rules = readRules(key)
    assert.ok(rules.trim(), key)
    assert.doesNotMatch(rules, /\$ARGUMENTS|NO_FINDINGS/)
    assert.doesNotMatch(rules, /^#{2,3}\s+What (NOT |not )?to flag/im)
  }
  assert.match(
    readFileSync(new URL("../../GLOBAL_AGENTS.md", import.meta.url), "utf8"),
    /ai\/rules\/index\.md/,
  )
  assert.match(reviewCore, /shared index\]\(\.\.\/\.\.\/rules\/index\.md\)/)
  const inspect = readFileSync(skillUrl("inspect"), "utf8")
  assert.match(inspect, /\.\.\/\.\.\/rules\/index\.md/)
  assert.match(inspect, /read-only/)
})
const financial = readRules("financial-programming")
const trading = readRules("quantitative-trading")
const risk = readRules("risk-management")

test("higher-level rules can be selected through the scope index", () => {
  for (const key of approvedRules)
    assert.match(index, new RegExp(`^\\| ${key}\\b`, "m"), key)
})

test("defensive inspector reconstructs deterministic system invariants", () => {
  const inspector = readRules("defensive-programming")
  assert.match(inspector, /canonical source/i)
  assert.match(inspector, /conservation|reconciliation/i)
  assert.match(inspector, /cross-view/i)
  assert.match(inspector, /valuation (basis|timestamp)/i)
  assert.match(inspector, /deposits[\s\S]*withdrawals[\s\S]*(returns|equity)/i)
  assert.match(inspector, /whole-book[\s\S]*positions[\s\S]*(NAV|performance)/i)
})

test("architecture inspector gates dependency recommendations on project evidence", () => {
  const inspector = readRules("architecture-direction")
  assert.match(inspector, /evidence hierarchy/i)
  assert.match(inspector, /dependency recommendation bar/i)
  assert.match(inspector, /migration[\s\S]*rollback/i)
  assert.match(inspector, /newer, popular, or personally\s+preferred/i)
  assert.match(inspector, /project direction/i)
})

test("quantitative research inspector requires falsification and robustness", () => {
  const inspector = readRules("quantitative-research")
  assert.match(inspector, /falsifiable hypothesis/i)
  assert.match(inspector, /multiple testing|repeated search/i)
  assert.match(inspector, /regime|structural break/i)
  assert.match(inspector, /subscription-credit|resource model/i)
  assert.match(inspector, /portfolio|allocation/i)
})

test("existing financial, trading, and risk inspectors cover complementary higher-level concerns", () => {
  assert.match(financial, /accounting identit/i)
  assert.match(financial, /cross-(ledger|view) reconciliation/i)
  assert.match(trading, /strategy premise|research evidence/i)
  assert.match(trading, /quantitative-research rules/i)
  assert.match(risk, /aggregate exposure/i)
  assert.match(risk, /concentration/i)
  assert.match(risk, /stress|scenario/i)
  assert.match(risk, /model uncertainty/i)
})

test("shared rules cover higher-level triggers and review categories", () => {
  for (const key of approvedRules) assert.match(index, new RegExp(key))
  for (const category of ["architecture", "financial", "strategy", "risk"])
    assert.match(reviewCore, new RegExp(`['\\\"]${category}['\\\"]`))
  assert.match(index, /stateful[\s\S]*reconciliation/i)
  assert.match(index, /architecture-direction.*dependency/i)
  assert.match(index, /quantitative-research.*forecast/i)
  assert.match(reviewCore, /architectural[\s\S]*strategic findings/i)
})
