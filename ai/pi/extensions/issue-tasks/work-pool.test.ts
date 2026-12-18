import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import { Effect, Either, Schema } from "effect"
import { TaskIdSchema } from "./model.ts"
import { openWorkPool } from "./work-pool.ts"

const nextTaskId = () => Schema.decodeSync(TaskIdSchema)(randomUUID())

const workId = nextTaskId()
const directDispatch = { work: workId, step: workId, units: 6 }

const openDefaultPool = () =>
  Effect.runPromise(openWorkPool([{ id: workId, budget: 10 }]))

test("invalid work and dispatch cannot allocate service", async () => {
  const entry = { id: workId, budget: 1 }

  for (const items of [[entry, entry], [{ id: workId, budget: Infinity }]]) {
    const result = await Effect.runPromise(Effect.either(openWorkPool(items)))
    assert.ok(Either.isLeft(result))
  }

  const pool = await openDefaultPool()

  const blankAgent = await Effect.runPromise(
    Effect.either(pool.claim("   ", directDispatch)),
  )
  assert.ok(Either.isLeft(blankAgent))
  assert.equal(blankAgent.left.code, "invalid_dispatch")

  for (const units of [-1, 0, 1.5, NaN, 11]) {
    const result = await Effect.runPromise(
      Effect.either(pool.claim("agent", { ...directDispatch, units })),
    )
    assert.ok(Either.isLeft(result))
  }

  assert.equal((await Effect.runPromise(pool.snapshot()))[0]?.available, 10)
})

test("competing dispatches cannot reserve a step twice or replay a release", async () => {
  const pool = await openDefaultPool()

  const results = await Effect.runPromise(
    Effect.all(
      ["worker-a", "worker-b"].map(agent =>
        Effect.either(pool.claim(agent, directDispatch)),
      ),
      { concurrency: "unbounded" },
    ),
  )

  const leases = results.filter(Either.isRight)
  assert.equal(leases.length, 1)

  const first = leases[0]?.right
  assert.ok(first)

  assert.deepEqual(
    await Effect.runPromise(pool.release(first, { kind: "yielded", used: 3 })),
    { work: workId, consumed: 3, available: 7 },
  )

  const second = await Effect.runPromise(
    pool.claim(first.agent, directDispatch),
  )

  const replay = await Effect.runPromise(
    Effect.either(pool.release(first, { kind: "completed", used: 1 })),
  )
  assert.ok(Either.isLeft(replay))
  assert.equal(replay.left.code, "stale_lease")

  assert.deepEqual(
    await Effect.runPromise(
      pool.release(second, { kind: "completed", used: 2 }),
    ),
    { work: workId, consumed: 5, available: 5 },
  )

  assert.equal(
    (await Effect.runPromise(pool.snapshot()))[0]?.steps[0]?.state,
    "completed",
  )
})

test("decomposition preserves service and siblings share the remaining allowance", async () => {
  const pool = await openDefaultPool()
  const first = await Effect.runPromise(pool.claim("worker-a", directDispatch))

  const stepA = nextTaskId()
  const stepB = nextTaskId()
  const stepC = nextTaskId()

  await Effect.runPromise(
    pool.release(first, {
      kind: "decomposed",
      used: 3,
      graph: [
        { id: stepA, after: [] },
        { id: stepB, after: [] },
        { id: stepC, after: [stepA, stepB] },
      ],
    }),
  )

  const claimStep = (step: typeof workId, units: number) =>
    pool.claim("worker", { work: workId, step, units })

  const sibling = await Effect.runPromise(claimStep(stepA, 5))

  assert.ok(
    Either.isLeft(await Effect.runPromise(Effect.either(claimStep(stepB, 3)))),
  )
  assert.ok(
    Either.isLeft(await Effect.runPromise(Effect.either(claimStep(stepC, 1)))),
  )

  const other = await Effect.runPromise(claimStep(stepB, 2))
  await Effect.runPromise(pool.release(sibling, { kind: "completed", used: 3 }))
  await Effect.runPromise(pool.release(other, { kind: "completed", used: 1 }))

  const finalLease = await Effect.runPromise(claimStep(stepC, 3))
  assert.deepEqual(
    await Effect.runPromise(
      pool.release(finalLease, { kind: "yielded", used: 3 }),
    ),
    { work: workId, consumed: 10, available: 0 },
  )

  assert.deepEqual(
    (await Effect.runPromise(pool.snapshot()))[0]?.steps.map(
      step => step.state,
    ),
    ["completed", "completed", "exhausted"],
  )
})

test("invalid charges and cyclic or incomplete graphs leave the lease recoverable", async () => {
  const pool = await openDefaultPool()
  const lease = await Effect.runPromise(pool.claim("worker-a", directDispatch))

  const stepA = nextTaskId()
  const stepB = nextTaskId()

  const invalidGraphs = [
    [],
    [{ id: workId, after: [] }],
    [{ id: stepA, after: [stepB] }],
    [
      { id: stepA, after: [stepB] },
      { id: stepB, after: [stepA] },
    ],
    [
      { id: stepA, after: [] },
      { id: stepA, after: [] },
    ],
  ]

  for (const graph of invalidGraphs) {
    const decision = await Effect.runPromise(
      Effect.either(
        pool.release(lease, { kind: "decomposed", graph, used: 1 }),
      ),
    )
    assert.ok(Either.isLeft(decision))
    assert.equal(decision.left.code, "invalid_plan")
  }

  for (const used of [-1, 0.5, 7, NaN]) {
    const decision = await Effect.runPromise(
      Effect.either(pool.release(lease, { kind: "completed", used })),
    )
    assert.ok(Either.isLeft(decision))
    assert.equal(decision.left.code, "invalid_usage")
  }

  assert.deepEqual(
    await Effect.runPromise(pool.release(lease, { kind: "yielded", used: 0 })),
    { work: workId, consumed: 0, available: 10 },
  )

  const decomposed = await Effect.runPromise(
    pool.claim("worker-a", directDispatch),
  )
  await Effect.runPromise(
    pool.release(decomposed, {
      kind: "decomposed",
      used: 1,
      graph: [{ id: stepA, after: [] }],
    }),
  )

  const childLease = await Effect.runPromise(
    pool.claim("worker-a", { work: workId, step: stepA, units: 2 }),
  )
  const nestedPlan = await Effect.runPromise(
    Effect.either(
      pool.release(childLease, {
        kind: "decomposed",
        used: 1,
        graph: [{ id: stepB, after: [] }],
      }),
    ),
  )
  assert.ok(Either.isLeft(nestedPlan))
  assert.equal(nestedPlan.left.code, "invalid_plan")
})
