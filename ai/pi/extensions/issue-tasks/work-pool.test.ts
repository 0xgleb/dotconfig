import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { Effect, Either, Schema } from "effect"
import { TaskIdSchema } from "./model.ts"
import { openWorkPool } from "./work-pool.ts"

const id = () => Schema.decodeSync(TaskIdSchema)(randomUUID())
const work = id()
const direct = { work, step: work, units: 6 }
const setup = () => Effect.runPromise(openWorkPool([{ id: work, budget: 10 }]))

test("invalid work and dispatch cannot allocate service", async () => {
  const entry = { id: work, budget: 1 }
  for (const items of [[entry, entry], [{ id: work, budget: Infinity }]]) {
    const result = await Effect.runPromise(Effect.either(openWorkPool(items)))
    assert.ok(Either.isLeft(result))
  }
  const pool = await setup()
  for (const units of [-1, 0, 1.5, NaN, 11]) {
    const result = await Effect.runPromise(
      Effect.either(pool.claim("agent", { ...direct, units })),
    )
    assert.ok(Either.isLeft(result))
  }
  assert.equal((await Effect.runPromise(pool.snapshot()))[0]?.available, 10)
})

test("competing dispatches cannot reserve a step twice or replay a release", async () => {
  const pool = await setup()
  const results = await Effect.runPromise(
    Effect.all(
      ["a", "b"].map(agent => Effect.either(pool.claim(agent, direct))),
      { concurrency: "unbounded" },
    ),
  )
  const leases = results.filter(Either.isRight)
  assert.equal(leases.length, 1)
  const first = leases[0]?.right
  assert.ok(first)
  assert.deepEqual(
    await Effect.runPromise(pool.release(first, { kind: "yielded", used: 3 })),
    { work, consumed: 3, available: 7 },
  )
  const second = await Effect.runPromise(pool.claim(first.agent, direct))
  assert.ok(
    Either.isLeft(
      await Effect.runPromise(
        Effect.either(pool.release(first, { kind: "completed", used: 1 })),
      ),
    ),
  )
  assert.deepEqual(
    await Effect.runPromise(
      pool.release(second, { kind: "completed", used: 2 }),
    ),
    { work, consumed: 5, available: 5 },
  )
  assert.equal(
    (await Effect.runPromise(pool.snapshot()))[0]?.steps[0]?.state,
    "completed",
  )
})

test("decomposition preserves service and siblings share the remaining allowance", async () => {
  const pool = await setup()
  const first = await Effect.runPromise(pool.claim("a", direct))
  const a = id(),
    b = id(),
    c = id()
  await Effect.runPromise(
    pool.release(first, {
      kind: "decomposed",
      used: 3,
      graph: [
        { id: a, after: [] },
        { id: b, after: [] },
        { id: c, after: [a, b] },
      ],
    }),
  )
  const claim = (step: typeof work, units: number) =>
    pool.claim("worker", { work, step, units })
  const sibling = await Effect.runPromise(claim(a, 5))
  assert.ok(Either.isLeft(await Effect.runPromise(Effect.either(claim(b, 3)))))
  assert.ok(Either.isLeft(await Effect.runPromise(Effect.either(claim(c, 1)))))
  const other = await Effect.runPromise(claim(b, 2))
  await Effect.runPromise(pool.release(sibling, { kind: "completed", used: 3 }))
  await Effect.runPromise(pool.release(other, { kind: "completed", used: 1 }))
  const last = await Effect.runPromise(claim(c, 3))
  assert.deepEqual(
    await Effect.runPromise(pool.release(last, { kind: "yielded", used: 3 })),
    { work, consumed: 10, available: 0 },
  )
  assert.deepEqual(
    (await Effect.runPromise(pool.snapshot()))[0]?.steps.map(
      step => step.state,
    ),
    ["completed", "completed", "exhausted"],
  )
})

test("invalid charges and cyclic or incomplete graphs leave the lease recoverable", async () => {
  const pool = await setup()
  const lease = await Effect.runPromise(pool.claim("a", direct))
  const a = id(),
    b = id()
  for (const graph of [
    [],
    [{ id: a, after: [b] }],
    [
      { id: a, after: [b] },
      { id: b, after: [a] },
    ],
    [
      { id: a, after: [] },
      { id: a, after: [] },
    ],
  ]) {
    const decision = await Effect.runPromise(
      Effect.either(
        pool.release(lease, { kind: "decomposed", graph, used: 1 }),
      ),
    )
    assert.ok(Either.isLeft(decision))
    assert.equal(decision.left.code, "invalid_plan")
  }
  for (const used of [-1, 0.5, 7, NaN]) {
    assert.ok(
      Either.isLeft(
        await Effect.runPromise(
          Effect.either(pool.release(lease, { kind: "completed", used })),
        ),
      ),
    )
  }
  assert.deepEqual(
    await Effect.runPromise(pool.release(lease, { kind: "yielded", used: 0 })),
    { work, consumed: 0, available: 10 },
  )
})
