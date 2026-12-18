import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"
import {
  reloadCommandRequest,
  reloadFailureDiagnostic,
} from "./manual-reload.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { Effect, Either } from "effect"

import { reloadAfterIdle as boundary } from "./manual-reload.ts"

test("reload waits for the streaming turn to end instead of accepting the TUI busy no-op", async () => {
  const events: string[] = []
  let streaming = true
  let release: () => void = () => {}
  const idle = new Promise<void>(resolve => {
    release = resolve
  })
  const operation = await boundary({
    waitForIdle: async () => {
      events.push("waiting")
      await idle
      streaming = false
    },
    reload: async () => {
      events.push(streaming ? "silently-skipped" : "reloaded")
    },
  })
  const pending = Effect.runPromise(operation)
  await Promise.resolve()
  assert.deepEqual(events, ["waiting"])
  release()
  await pending
  assert.deepEqual(events, ["waiting", "reloaded"])
})

test("idle and reload failures remain typed and never masquerade as success", async () => {
  for (const phase of ["idle", "reload"]) {
    let calls = 0
    const operation = await boundary({
      waitForIdle: async () => {
        if (phase === "idle") throw new Error("fixture idle")
      },
      reload: async () => {
        calls++
        throw new Error("fixture reload")
      },
    })
    const outcome = await Effect.runPromise(Effect.either(operation))
    assert.ok(Either.isLeft(outcome))
    assert.equal(outcome.left.phase, phase)
    assert.equal(calls, phase === "idle" ? 0 : 1)
  }
})

test("manual command never touches a replaced context, even if reload rejects", async () => {
  const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8")
  const registration = source.slice(
    source.indexOf('pi.registerCommand("reload-runtime"'),
    source.indexOf('pi.registerTool({\n    name: "reload_pi"'),
  )
  for (const reject of [true, false]) {
    const errors: string[] = []
    let replaced = false
    const handler = runInNewContext(registration, {
      pi: {
        registerCommand: (_name: string, spec: { handler: unknown }) =>
          spec.handler,
      },
      armManualReload: () => {},
      clearManualReloadPending: () => {},
      reloadCommandRequest,
      reloadAfterIdle: boundary,
      reloadFailureDiagnostic,
      Effect,
      randomUUID: () => "fixture",
      process: { stderr: { write: (text: string) => errors.push(text) } },
    })
    await handler("", {
      get ui() {
        assert.equal(replaced, false)
        return { setStatus: () => {}, notify: () => {} }
      },
      waitForIdle: async () => {},
      reload: async () => {
        replaced = true
        if (reject) throw new Error("host rejected after replacement")
      },
    })
    assert.equal(replaced, true)
    assert.equal(errors.length, reject ? 1 : 0)
    if (reject) assert.match(errors.join(""), /host rejected after replacement/)
  }
})
