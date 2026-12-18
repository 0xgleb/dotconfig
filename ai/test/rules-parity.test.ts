import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("../../", import.meta.url))
const localRulesDir = join(repoRoot, "ai", "rules")
const orgRulesDir = join(homedir(), "code", "dataclique", "rules")

const listRelativeFiles = (root: string, current = root): string[] => {
  const entries = readdirSync(current, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = join(current, entry.name)
    if (entry.isDirectory()) {
      files.push(...listRelativeFiles(root, full))
    } else if (entry.isFile()) {
      files.push(relative(root, full))
    }
  }
  return files.sort()
}

test("ai/rules is a byte-identical strict superset of ~/code/dataclique/rules", t => {
  if (!existsSync(orgRulesDir)) {
    t.skip(`${orgRulesDir} not present in this environment`)
    return
  }

  const orgFiles = listRelativeFiles(orgRulesDir)
  assert.ok(orgFiles.length > 0, "expected org rules files in dataclique/rules")

  const missing: string[] = []
  const diverged: string[] = []

  for (const rel of orgFiles) {
    const orgPath = join(orgRulesDir, rel)
    const localPath = join(localRulesDir, rel)
    if (!existsSync(localPath)) {
      missing.push(rel)
      continue
    }
    const orgBytes = readFileSync(orgPath)
    const localBytes = readFileSync(localPath)
    if (!orgBytes.equals(localBytes)) {
      diverged.push(rel)
    }
  }

  assert.deepEqual(
    missing,
    [],
    `ai/rules/ is missing files from ~/code/dataclique/rules/: ${missing.join(", ")}`,
  )
  assert.deepEqual(
    diverged,
    [],
    `ai/rules/ diverged from ~/code/dataclique/rules/: ${diverged.join(", ")}`,
  )
})
