import assert from "node:assert/strict"
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { join, relative } from "node:path"
import test from "node:test"
import { Either } from "effect"
import { listActiveReviewRepos, resolveWorkspace } from "./workspace.ts"

const root = realpathSync(process.cwd())
const manifest = (repos: string) => `owner = "0xgleb"
[backlog]
human = "github"
agent = "beads"
[repos]
${repos}
`

const fixture = (run: (file: string, other: string) => void) => {
  const base = join(root, ".tmp/workspace-resolver")
  mkdirSync(base, { recursive: true })
  const dir = mkdtempSync(join(base, "manifest-"))
  try {
    run(join(dir, "workspace.toml"), join(dir, "other.toml"))
  } finally {
    rmSync(dir, { recursive: true })
  }
}

test("review and execution use the same external checkout and declared owner", () =>
  fixture((file, other) => {
    const path = `~/${relative(homedir(), root)}`
    const source = manifest(
      `dotconfig = { active = true, path = ${JSON.stringify(path)} }\n"other.repo".active = false`,
    )
    writeFileSync(file, source)
    const result = resolveWorkspace(join(root, "ai/pi"), [file])
    assert.ok(Either.isRight(result))
    assert.equal(result.right?.repo, "0xgleb/dotconfig")
    assert.equal(result.right.backlog.agent, "beads")
    assert.deepEqual(
      listActiveReviewRepos(file),
      Either.right([{ repo: "0xgleb/dotconfig", checkout: root }]),
    )
    writeFileSync(other, source)
    const conflict = resolveWorkspace(root, [file, other])
    assert.ok(Either.isLeft(conflict))
    assert.equal(conflict.left.code, "ambiguous_workspace")
  }))

test("inactive declarations and missing nested checkouts do not match their enclosing repository", () =>
  fixture(file => {
    writeFileSync(
      file,
      manifest(
        `dotconfig = { active = false, path = ${JSON.stringify(root)} }\nmissing.active = true`,
      ),
    )
    assert.deepEqual(resolveWorkspace(root, [file]), Either.right(null))
    assert.deepEqual(listActiveReviewRepos(file), Either.right([]))
  }))

test("malformed scope cannot enable pickup", () =>
  fixture(file => {
    for (const repos of [
      'dotconfig.active = "false"',
      '"..".active = true',
      "invalid = [",
    ]) {
      writeFileSync(file, manifest(repos))
      const result = resolveWorkspace(root, [file])
      assert.ok(Either.isLeft(result))
      assert.equal(result.left.code, "invalid_manifest")
    }
  }))
