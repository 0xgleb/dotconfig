import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8")

test("managed Pi settings select the pinned third-party Telegram extension", () => {
  const settings = JSON.parse(read("../pi.settings.json"))
  assert.deepEqual(
    settings.packages.filter((name: string) => name.includes("pi-telegram")),
    ["/Users/0xgleb/.pi/agent/packages/pi-telegram"],
  )
  assert.doesNotMatch(
    read("../pi/extensions/classified-workflows/main.ts"),
    /remote-control\/index\.ts|\bremoteControl\(/u,
  )
})
