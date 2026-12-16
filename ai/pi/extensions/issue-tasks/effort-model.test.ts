import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { Effect, Either, Option } from "effect"
import { isFibonacciEffort } from "../shared/fibonacci-effort.ts"
import { createEffortModel } from "./effort-model.ts"

const agent = {
  model: "provider/model",
  thinking: "high",
  dotconfig: "a".repeat(40),
} as const
const sample = {
  id: randomUUID(),
  effort: 3,
  configuration: agent,
  turns: 4n,
  waitingMs: 7000,
}

test("only completed service with matching original effort and configuration informs predictions", async () => {
  const model = createEffortModel()
  const effort = sample.effort
  assert.ok(isFibonacciEffort(effort))
  assert.ok(Option.isNone(model.predict(effort, agent)))
  await Effect.runPromise(model.observe(sample))
  await Effect.runPromise(
    model.observe({ ...sample, configuration: { ...agent } }),
  )
  await Effect.runPromise(
    model.observe({ ...sample, id: randomUUID(), turns: 7n, waitingMs: 0 }),
  )
  assert.deepEqual(
    model.predict(effort, agent),
    Option.some({ samples: 2, turns: 6n }),
  )
  for (const other of [
    { ...agent, model: "provider/other" },
    { ...agent, thinking: "low" as const },
    { ...agent, dotconfig: "b".repeat(40) },
  ])
    assert.ok(Option.isNone(model.predict(effort, other)))
  const revised = Number(5)
  assert.ok(isFibonacciEffort(revised))
  assert.ok(Option.isNone(model.predict(revised, agent)))
})

test("invalid measurements and conflicting replay leave the initial sample intact", async () => {
  const model = createEffortModel()
  const effort = sample.effort
  assert.ok(isFibonacciEffort(effort))
  await Effect.runPromise(model.observe(sample))
  for (const patch of [
    { turns: -1n },
    { waitingMs: NaN },
    { effort: 4 },
    { configuration: { ...agent, dotconfig: "unknown" } },
    { turns: 9n },
  ]) {
    const result = await Effect.runPromise(
      Effect.either(model.observe({ ...sample, ...patch })),
    )
    assert.ok(Either.isLeft(result))
    assert.equal(result.left.code, patch.turns === 9n ? "conflict" : "invalid")
  }
  assert.deepEqual(
    model.predict(effort, agent),
    Option.some({ samples: 1, turns: 4n }),
  )
})
