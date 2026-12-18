import { Data, Effect, Ref, Schema } from "effect"
import type { AgentIdentity } from "../agent-registry/registry.ts"
import { TaskIdSchema, type TaskId } from "./model.ts"

export interface Step {
  /** Stable step identity within this outcome. */
  readonly id: TaskId
  /** Steps in this plan that must complete first. */
  readonly after: readonly TaskId[]
}

export interface Work {
  /** Stable outcome identity, including after decomposition. */
  readonly id: TaskId
  /** Total service units available across all steps. */
  readonly budget: number
}

export interface Dispatch {
  /** Outcome whose allowance pays for the step. */
  readonly work: TaskId
  /** Direct work uses the outcome ID as its step. */
  readonly step: TaskId
  /** Service units to reserve until release. */
  readonly units: number
}

export interface Lease extends Dispatch {
  /** Registry identity that acquired this step. */
  readonly agent: AgentIdentity["id"]
}

export type ExecutionOutcome = {
  /** Actual service units consumed from this reservation. */
  readonly used: number
} & (
  | { readonly kind: "completed" | "yielded" }
  | { readonly kind: "decomposed"; readonly graph: readonly Step[] }
)

export interface Receipt {
  /** Identity to which this cumulative charge belongs. */
  readonly work: TaskId
  /** Service units consumed by every step so far. */
  readonly consumed: number
  /** Unspent service units excluding active reservations. */
  readonly available: number
}

export interface WorkSnapshot extends Receipt {
  /** All steps, including unavailable and completed work. */
  readonly steps: readonly {
    /** Direct or decomposed step identity. */
    readonly id: TaskId
    /** Current eligibility at snapshot time, not a reservation. */
    readonly state: "ready" | "waiting" | "leased" | "completed" | "exhausted"
  }[]
}

export type WorkPoolSnapshot = readonly WorkSnapshot[]

export class PoolError extends Data.TaggedError("PoolError")<{
  /** Invalid work or non-unique outcome identity at admission. */
  readonly code: "invalid_work" | "duplicate_work"
}> {}

export class ClaimError extends Data.TaggedError("ClaimError")<{
  /** Why this proposed dispatch could not reserve capacity. */
  readonly code: "unavailable" | "invalid_dispatch" | "insufficient_budget"
}> {}

export class ReleaseError extends Data.TaggedError("ReleaseError")<{
  /** Rejected release leaves the reservation intact. */
  readonly code: "stale_lease" | "invalid_usage" | "invalid_plan"
}> {}

export interface WorkPool {
  /** Observe every outcome without assigning work. */
  readonly snapshot: () => Effect.Effect<WorkPoolSnapshot, PoolError>
  /** Atomically reserve a ready step and parent capacity. */
  readonly claim: (
    agent: AgentIdentity["id"],
    dispatch: Dispatch,
  ) => Effect.Effect<Lease, ClaimError>
  /** Settle the original lease exactly once. */
  readonly release: (
    lease: Lease,
    outcome: ExecutionOutcome,
  ) => Effect.Effect<Receipt, ReleaseError>
}

interface Account extends Work {
  readonly consumed: number
  readonly steps: readonly Step[]
  readonly leases: ReadonlyMap<TaskId, Lease>
  readonly completed: ReadonlySet<TaskId>
}

type Accounts = ReadonlyMap<TaskId, Account>

type StepState = WorkSnapshot["steps"][number]["state"]

const validId = Schema.is(TaskIdSchema)

const receipt = (account: Account): Receipt => {
  let available = account.budget - account.consumed
  for (const lease of account.leases.values()) {
    available -= lease.units
  }

  return { work: account.id, consumed: account.consumed, available }
}

const isReady = (account: Account, step: Step): boolean =>
  !account.completed.has(step.id) &&
  !account.leases.has(step.id) &&
  step.after.every(id => account.completed.has(id))

const stepState = (
  account: Account,
  step: Step,
  available: number,
): StepState => {
  if (account.completed.has(step.id)) return "completed"
  if (account.leases.has(step.id)) return "leased"
  if (account.consumed === account.budget) return "exhausted"
  if (available > 0 && isReady(account, step)) return "ready"

  return "waiting"
}

const snapshotAccount = (account: Account): WorkSnapshot => {
  const balance = receipt(account)

  return {
    ...balance,
    steps: account.steps.map(step => ({
      id: step.id,
      state: stepState(account, step, balance.available),
    })),
  }
}

const isValidGraph = (parent: TaskId, graph: readonly Step[]): boolean => {
  const pending = new Map(graph.map(step => [step.id, step.after.length]))
  if (
    graph.length === 0 ||
    pending.has(parent) ||
    pending.size !== graph.length
  ) {
    return false
  }

  const followers = new Map<TaskId, TaskId[]>()
  const queue: TaskId[] = []

  for (const step of graph) {
    if (!validId(step.id)) return false
    if (step.after.length === 0) queue.push(step.id)

    for (const dependency of step.after) {
      if (!pending.has(dependency)) return false
      const children = followers.get(dependency) ?? []
      children.push(step.id)
      followers.set(dependency, children)
    }
  }

  for (const id of queue) {
    for (const child of followers.get(id) ?? []) {
      const remaining = pending.get(child)
      if (remaining === undefined || remaining < 1) return false
      pending.set(child, remaining - 1)
      if (remaining === 1) queue.push(child)
    }
  }

  return queue.length === graph.length
}

const applyClaim = (
  accounts: Accounts,
  agent: AgentIdentity["id"],
  dispatch: Dispatch,
): [Effect.Effect<Lease, ClaimError>, Accounts] => {
  const reject = (
    code: ClaimError["code"],
  ): [Effect.Effect<never, ClaimError>, Accounts] => [
    Effect.fail(new ClaimError({ code })),
    accounts,
  ]

  if (
    !agent.trim() ||
    !Number.isSafeInteger(dispatch.units) ||
    dispatch.units < 1
  ) {
    return reject("invalid_dispatch")
  }

  const account = accounts.get(dispatch.work)
  const step = account?.steps.find(item => item.id === dispatch.step)

  if (!account || !step || !isReady(account, step)) {
    return reject("unavailable")
  }

  if (dispatch.units > receipt(account).available) {
    return reject("insufficient_budget")
  }

  const lease: Lease = Object.freeze({
    work: dispatch.work,
    step: dispatch.step,
    units: dispatch.units,
    agent,
  })
  const leases = new Map(account.leases).set(step.id, lease)
  const updated = new Map(accounts).set(account.id, { ...account, leases })

  return [Effect.succeed(lease), updated]
}

const applyRelease = (
  accounts: Accounts,
  lease: Lease,
  outcome: ExecutionOutcome,
): [Effect.Effect<Receipt, ReleaseError>, Accounts] => {
  const reject = (
    code: ReleaseError["code"],
  ): [Effect.Effect<never, ReleaseError>, Accounts] => [
    Effect.fail(new ReleaseError({ code })),
    accounts,
  ]

  const account = accounts.get(lease.work)
  if (!account || account.leases.get(lease.step) !== lease) {
    return reject("stale_lease")
  }

  if (
    !Number.isSafeInteger(outcome.used) ||
    outcome.used < 0 ||
    outcome.used > lease.units
  ) {
    return reject("invalid_usage")
  }

  let steps = account.steps
  if (outcome.kind === "decomposed") {
    if (lease.step !== account.id || !isValidGraph(account.id, outcome.graph)) {
      return reject("invalid_plan")
    }

    steps = outcome.graph.map(({ id, after }) => ({
      id,
      after: [...after],
    }))
  }

  const leases = new Map(account.leases)
  leases.delete(lease.step)

  const completed = new Set(account.completed)
  if (outcome.kind === "completed") completed.add(lease.step)

  const nextAccount: Account = {
    ...account,
    steps,
    leases,
    completed,
    consumed: account.consumed + outcome.used,
  }
  const updated = new Map(accounts).set(account.id, nextAccount)

  return [Effect.succeed(receipt(nextAccount)), updated]
}

const bindPool = (state: Ref.Ref<Accounts>): WorkPool => ({
  snapshot: () =>
    Ref.get(state).pipe(
      Effect.map(accounts => Array.from(accounts.values(), snapshotAccount)),
    ),

  claim: (agent, dispatch) =>
    Effect.flatten(
      Ref.modify(state, accounts => applyClaim(accounts, agent, dispatch)),
    ),

  release: (lease, outcome) =>
    Effect.flatten(
      Ref.modify(state, accounts => applyRelease(accounts, lease, outcome)),
    ),
})

/** Share one instance among local workers. Lease objects are process-local capabilities. */
export const openWorkPool = (
  work: readonly Work[],
): Effect.Effect<WorkPool, PoolError> =>
  Effect.gen(function* () {
    const accounts = new Map<TaskId, Account>()

    for (const { id, budget } of work) {
      if (!validId(id) || !Number.isSafeInteger(budget) || budget < 1) {
        return yield* Effect.fail(new PoolError({ code: "invalid_work" }))
      }

      if (accounts.has(id)) {
        return yield* Effect.fail(new PoolError({ code: "duplicate_work" }))
      }

      accounts.set(id, {
        id,
        budget,
        consumed: 0,
        steps: [{ id, after: [] }],
        leases: new Map(),
        completed: new Set(),
      })
    }

    const state = yield* Ref.make<Accounts>(accounts)

    return bindPool(state)
  })
