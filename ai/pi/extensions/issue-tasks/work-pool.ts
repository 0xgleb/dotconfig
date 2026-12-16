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

const receipt = (account: Account): Receipt => {
  let available = account.budget - account.consumed
  for (const lease of account.leases.values()) available -= lease.units
  return { work: account.id, consumed: account.consumed, available }
}

const ready = (account: Account, step: Step) =>
  !account.completed.has(step.id) &&
  !account.leases.has(step.id) &&
  step.after.every(id => account.completed.has(id))

const snapshot = (account: Account): WorkSnapshot => {
  const balance = receipt(account)
  return {
    ...balance,
    steps: account.steps.map(step => ({
      id: step.id,
      state: account.completed.has(step.id)
        ? "completed"
        : account.leases.has(step.id)
          ? "leased"
          : account.consumed === account.budget
            ? "exhausted"
            : balance.available > 0 && ready(account, step)
              ? "ready"
              : "waiting",
    })),
  }
}

const validId = Schema.is(TaskIdSchema)

const validGraph = (parent: TaskId, graph: readonly Step[]): boolean => {
  const pending = new Map(graph.map(step => [step.id, step.after.length]))
  if (!graph.length || pending.has(parent) || pending.size !== graph.length)
    return false
  const followers = new Map<TaskId, TaskId[]>()
  const queue: TaskId[] = []
  for (const step of graph) {
    if (!validId(step.id)) return false
    if (!step.after.length) queue.push(step.id)
    for (const id of step.after) {
      if (!pending.has(id)) return false
      const children = followers.get(id) ?? []
      children.push(step.id)
      followers.set(id, children)
    }
  }
  for (const id of queue) {
    for (const child of followers.get(id) ?? []) {
      const count = pending.get(child)
      if (count === undefined || count < 1) return false
      pending.set(child, count - 1)
      if (count === 1) queue.push(child)
    }
  }
  return queue.length === graph.length
}

const bindPool = (state: Ref.Ref<Accounts>): WorkPool => ({
  snapshot: () =>
    Ref.get(state).pipe(
      Effect.map(accounts => Array.from(accounts.values(), snapshot)),
    ),
  claim: (agent, dispatch) =>
    Effect.flatten(
      Ref.modify(
        state,
        (accounts): [Effect.Effect<Lease, ClaimError>, Accounts] => {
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
          )
            return reject("invalid_dispatch")
          const account = accounts.get(dispatch.work)
          const step = account?.steps.find(item => item.id === dispatch.step)
          if (!account || !step || !ready(account, step))
            return reject("unavailable")
          if (dispatch.units > receipt(account).available)
            return reject("insufficient_budget")
          const lease = Object.freeze({ ...dispatch, agent })
          const leases = new Map(account.leases).set(step.id, lease)
          return [
            Effect.succeed(lease),
            new Map(accounts).set(account.id, { ...account, leases }),
          ]
        },
      ),
    ),
  release: (lease, outcome) =>
    Effect.flatten(
      Ref.modify(
        state,
        (accounts): [Effect.Effect<Receipt, ReleaseError>, Accounts] => {
          const reject = (
            code: ReleaseError["code"],
          ): [Effect.Effect<never, ReleaseError>, Accounts] => [
            Effect.fail(new ReleaseError({ code })),
            accounts,
          ]
          const account = accounts.get(lease.work)
          if (!account || account.leases.get(lease.step) !== lease)
            return reject("stale_lease")
          if (
            !Number.isSafeInteger(outcome.used) ||
            outcome.used < 0 ||
            outcome.used > lease.units
          )
            return reject("invalid_usage")
          let steps = account.steps
          if (outcome.kind === "decomposed") {
            if (
              lease.step !== account.id ||
              !validGraph(account.id, outcome.graph)
            )
              return reject("invalid_plan")
            steps = outcome.graph.map(({ id, after }) => ({
              id,
              after: [...after],
            }))
          }
          const leases = new Map(account.leases)
          leases.delete(lease.step)
          const completed = new Set(account.completed)
          if (outcome.kind === "completed") completed.add(lease.step)
          const next = {
            ...account,
            steps,
            leases,
            completed,
            consumed: account.consumed + outcome.used,
          }
          return [
            Effect.succeed(receipt(next)),
            new Map(accounts).set(account.id, next),
          ]
        },
      ),
    ),
})

/** Share one instance among local workers. Lease objects are process-local capabilities. */
export const openWorkPool = (
  work: readonly Work[],
): Effect.Effect<WorkPool, PoolError> =>
  Effect.gen(function* () {
    const accounts = new Map<TaskId, Account>()
    for (const { id, budget } of work) {
      if (!validId(id) || !Number.isSafeInteger(budget) || budget < 1)
        return yield* Effect.fail(new PoolError({ code: "invalid_work" }))
      if (accounts.has(id))
        return yield* Effect.fail(new PoolError({ code: "duplicate_work" }))
      accounts.set(id, {
        id,
        budget,
        consumed: 0,
        steps: [{ id, after: [] }],
        leases: new Map(),
        completed: new Set(),
      })
    }
    return bindPool(yield* Ref.make<Accounts>(accounts))
  })
