import assert from "node:assert/strict"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import test from "node:test"

const skillUrl = (name: string) =>
  new URL(`../skills/${name}/SKILL.md`, import.meta.url)
const readRules = (name: string): string =>
  readFileSync(new URL("rules.md", skillUrl(name)), "utf8")

const approvedSkills = [
  "defensive-programming-inspector",
  "architecture-direction-inspector",
  "quantitative-research-inspector",
] as const

const index = readRules("review-core")
const reviewCore = readFileSync(skillUrl("review-core"), "utf8")

test("implementation, panel and standalone inspectors share one rule index", () => {
  const skills = readdirSync(new URL("../skills/", import.meta.url))
    .filter(name => name.endsWith("-inspector"))
    .sort()
  const entries = [...index.matchAll(/^\| [\w-]+ \| `([\w-]+-inspector)`/gm)]
  assert.deepEqual(entries.map(entry => entry[1]).sort(), skills)
  for (const name of skills) {
    const wrapper = readFileSync(skillUrl(name), "utf8")
    assert.match(wrapper, /^description: .+/m)
    assert.match(wrapper, /\(rules\.md\)/)
    assert.match(wrapper, /review-core\/inspect\.md/)
    assert.doesNotMatch(readRules(name), /\$ARGUMENTS|NO_FINDINGS/)
  }
  assert.match(
    readFileSync(new URL("../../GLOBAL_AGENTS.md", import.meta.url), "utf8"),
    /review-core\/rules\.md/,
  )
  assert.match(reviewCore, /shared index\]\(rules\.md\)/)
  assert.match(reviewCore, /one.*independent `review` lane/)
  assert.match(reviewCore, /add one focused inspector/)
})
const financial = readRules("financial-programming-inspector")
const trading = readRules("quantitative-trading-inspector")
const risk = readRules("risk-management-inspector")

test("approved higher-level inspector skills exist", () => {
  for (const name of approvedSkills)
    assert.equal(existsSync(skillUrl(name)), true, `${name} must exist`)
})

test("defensive inspector reconstructs deterministic system invariants", () => {
  const inspector = readRules("defensive-programming-inspector")
  assert.match(inspector, /canonical source/i)
  assert.match(inspector, /conservation|reconciliation/i)
  assert.match(inspector, /cross-view/i)
  assert.match(inspector, /valuation (basis|timestamp)/i)
  assert.match(inspector, /deposits[\s\S]*withdrawals[\s\S]*(returns|equity)/i)
  assert.match(inspector, /whole-book[\s\S]*positions[\s\S]*(NAV|performance)/i)
})

test("architecture inspector gates dependency recommendations on project evidence", () => {
  const inspector = readRules("architecture-direction-inspector")
  assert.match(inspector, /evidence hierarchy/i)
  assert.match(inspector, /dependency recommendation bar/i)
  assert.match(inspector, /migration[\s\S]*rollback/i)
  assert.match(inspector, /newer, popular, or personally\s+preferred/i)
  assert.match(inspector, /project direction/i)
})

test("quantitative research inspector requires falsification and robustness", () => {
  const inspector = readRules("quantitative-research-inspector")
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
  for (const name of approvedSkills) assert.match(index, new RegExp(name))
  for (const category of ["architecture", "financial", "strategy", "risk"])
    assert.match(reviewCore, new RegExp(`['\\\"]${category}['\\\"]`))
  assert.match(index, /stateful[\s\S]*reconciliation/i)
  assert.match(index, /architecture-direction.*dependency/i)
  assert.match(index, /quantitative-research.*forecast/i)
  assert.match(reviewCore, /architectural[\s\S]*strategic findings/i)
})
