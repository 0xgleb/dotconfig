import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")

test("runtime registration identity is process-scoped", () => {
  assert.match(
    source,
    /id: runtimeAgentId\(ctx\.sessionManager\.getSessionId\(\), process\.pid\)/u,
  )
  assert.match(
    source,
    /requestedAgentId === ctx\.sessionManager\.getSessionId\(\)[\s\S]*?identity\(ctx\)\.id/u,
  )
})

test("startup and sync abandon captured contexts when reload shuts down their runtime", () => {
  assert.match(source, /let lifecycleEpoch = 0/)
  assert.match(source, /let activeLifecycleEpoch: number \| undefined/)
  assert.match(
    source,
    /const sync = async \([\s\S]*?expectedEpoch = activeLifecycleEpoch/,
  )
  assert.match(source, /expectedEpoch !== activeLifecycleEpoch/)
  assert.match(
    source,
    /const epoch = \+\+lifecycleEpoch[\s\S]*?activeLifecycleEpoch = epoch[\s\S]*?await sync\(ctx, epoch\)/,
  )
  assert.match(
    source,
    /pi\.on\("session_shutdown"[\s\S]*?activeLifecycleEpoch = undefined/,
  )
  assert.match(
    source,
    /pi\.on\("session_shutdown"[\s\S]*?finally \{[\s\S]*?store\.close\(\)/,
  )
  assert.match(
    source,
    /pi\.on\("agent_settled"[\s\S]*?const epoch = activeLifecycleEpoch[\s\S]*?ctx !== latestCtx \|\| epoch === undefined[\s\S]*?sync\(ctx, epoch\)/,
  )
})

test("destructive clear requires explicit confirmation and preserves one project tree", () => {
  assert.match(source, /request\.action === "clear"/)
  assert.match(source, /clear all registry state except preserved project/)
  assert.match(
    source,
    /store\.clearExceptProject\(\{ preservedProject, now \}\)/,
  )
})
