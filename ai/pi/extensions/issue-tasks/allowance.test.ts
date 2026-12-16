import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { Effect, Either, Schema } from "effect"
import { createOwnerAllowance } from "../classified-workflows/owner-allowance.ts"
import { openQuantum } from "./allowance.ts"
import { TaskIdSchema } from "./model.ts"
import { openWorkPool } from "./work-pool.ts"

const setup = async () => {
  let now = 1000
  const session = createOwnerAllowance({
    inheritedDeadline: "2000",
    now: () => now,
    schedule: () => 1,
    clear: () => {},
    persist: () => {},
    cancel: () => {},
  })
  assert.ok(Either.isRight(session.ownerInput(now)))
  const work = Schema.decodeSync(TaskIdSchema)(randomUUID())
  const pool = await Effect.runPromise(openWorkPool([{ id: work, budget: 10 }]))
  const claim = () =>
    Effect.runPromise(
      openQuantum(session, pool, "agent", { work, step: work, units: 5 }),
    )
  return {
    pool,
    claim,
    expire: () => {
      now = 2001
    },
  }
}

test("operation limits do not end a quantum and siblings cannot extend it", async () => {
  const { claim, pool } = await setup()
  const slice = await claim()
  const small = await Effect.runPromise(slice.operation(2))
  const large = await Effect.runPromise(slice.operation(20))
  assert.equal(await Effect.runPromise(small.consume(2)), 0)
  assert.equal(await Effect.runPromise(small.exhausted), "operation")
  assert.equal(await Effect.runPromise(large.remaining()), 3)
  assert.equal(await Effect.runPromise(large.consume(3)), 0)
  assert.equal(await Effect.runPromise(small.exhausted), "quantum")
  assert.equal((await Effect.runPromise(slice.settle("yielded"))).consumed, 5)
  assert.equal(
    (await Effect.runPromise(pool.snapshot()))[0]?.steps[0]?.state,
    "ready",
  )
  assert.ok(
    Either.isLeft(
      await Effect.runPromise(Effect.either(slice.settle("yielded"))),
    ),
  )
  const next = await claim()
  assert.equal(await Effect.runPromise(next.remaining()), 5)
  await Effect.runPromise(next.consume(1))
  await Effect.runPromise(next.settle("completed"))
  assert.equal(
    (await Effect.runPromise(pool.snapshot()))[0]?.steps[0]?.state,
    "completed",
  )
})

test("inherited session expiry stops child service but permits settlement", async () => {
  const { claim, expire } = await setup()
  const slice = await claim()
  const child = await Effect.runPromise(slice.operation(3))
  await Effect.runPromise(child.consume(1))
  expire()
  assert.equal(await Effect.runPromise(child.exhausted), "session")
  const result = await Effect.runPromise(Effect.either(child.consume(1)))
  assert.ok(Either.isLeft(result))
  assert.equal(result.left.code, "session")
  assert.equal((await Effect.runPromise(slice.settle("yielded"))).consumed, 1)
})

test("invalid usage and competing charges cannot overspend", async () => {
  const { claim } = await setup()
  const slice = await claim()
  for (const units of [-1, 0, NaN, 1.5, 6])
    assert.ok(
      Either.isLeft(
        await Effect.runPromise(Effect.either(slice.consume(units))),
      ),
    )
  const result = await Effect.runPromise(
    Effect.all(
      [Effect.either(slice.consume(3)), Effect.either(slice.consume(3))],
      { concurrency: "unbounded" },
    ),
  )
  assert.equal(result.filter(Either.isRight).length, 1)
  assert.equal((await Effect.runPromise(slice.settle("yielded"))).consumed, 3)
})
