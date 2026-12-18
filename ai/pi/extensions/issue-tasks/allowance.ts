import { Data, Effect, Either, Exit, Ref } from "effect"
import type {
  ClaimError,
  Dispatch,
  Lease,
  Receipt,
  ReleaseError,
  WorkPool,
} from "./work-pool.ts"

export type Exhaustion = "session" | "quantum" | "operation"

export class AllowanceError extends Data.TaggedError("AllowanceError")<{
  /** Invalid requests and session failures are distinct from normal exhaustion. */
  readonly code: "invalid_units" | "session_unavailable" | "closed" | Exhaustion
}> {}

export interface Allowance {
  /** Remaining service units under both the lease and operation caps. */
  readonly remaining: () => Effect.Effect<number, AllowanceError>
  /** Atomically charge observed service to this operation and its quantum. */
  readonly consume: (units: number) => Effect.Effect<number, AllowanceError>
  /** Live exhaustion at a cooperative scheduling boundary. */
  readonly exhausted: Effect.Effect<Exhaustion | undefined, AllowanceError>
}

export interface Quantum extends Allowance {
  /** Limit an operation without increasing the shared reservation. */
  readonly operation: (
    units: number,
  ) => Effect.Effect<Allowance, AllowanceError>
  /** Settle the lease at a safe boundary, charging only actual service. */
  readonly settle: (
    result: "completed" | "yielded",
  ) => Effect.Effect<Receipt, ReleaseError | AllowanceError>
}

export interface Session {
  /** Existing session runtime checks the inherited deadline and cancellation. */
  readonly admit: () => Either.Either<unknown, { readonly code: string }>
}

interface QuantumState {
  readonly available: number
  readonly closed: boolean
  readonly nextOperationId: number
  readonly operations: ReadonlyMap<number, number>
}

type SessionStop = "session" | "session_unavailable" | undefined

const failAllowance = (code: AllowanceError["code"]) =>
  Effect.fail(new AllowanceError({ code }))

const isPositiveUnits = (units: number): boolean =>
  Number.isSafeInteger(units) && units > 0

const sessionBoundary = (session: Session): SessionStop => {
  const decision = session.admit()
  if (Either.isRight(decision)) return undefined

  if (decision.left.code === "expired" || decision.left.code === "closed") {
    return "session"
  }

  return "session_unavailable"
}

const exhaustionReason = (
  stop: "session" | undefined,
  available: number,
  remaining: number,
): Exhaustion | undefined => {
  if (stop) return stop
  if (available === 0) return "quantum"
  if (remaining === 0) return "operation"

  return undefined
}

const createAllowance = (
  session: Session,
  stateRef: Ref.Ref<QuantumState>,
  operationId: number,
): Allowance => {
  const exhausted: Allowance["exhausted"] = Effect.flatMap(
    Ref.get(stateRef),
    state => {
      if (state.closed) return failAllowance("closed")

      const stop = sessionBoundary(session)
      if (stop === "session_unavailable") return failAllowance(stop)

      const remaining = state.operations.get(operationId) ?? 0

      return Effect.succeed(exhaustionReason(stop, state.available, remaining))
    },
  )

  const remaining: Allowance["remaining"] = () =>
    Effect.flatMap(exhausted, stop => {
      if (stop) return Effect.succeed(0)

      return Effect.map(Ref.get(stateRef), state =>
        Math.min(state.available, state.operations.get(operationId) ?? 0),
      )
    })

  const consume: Allowance["consume"] = units =>
    Effect.flatten(
      Ref.modify(
        stateRef,
        (state): [Effect.Effect<number, AllowanceError>, QuantumState] => {
          if (!isPositiveUnits(units)) {
            return [failAllowance("invalid_units"), state]
          }

          if (state.closed) return [failAllowance("closed"), state]

          const stop = sessionBoundary(session)
          if (stop) return [failAllowance(stop), state]

          if (units > state.available) return [failAllowance("quantum"), state]

          const operationRemaining = state.operations.get(operationId) ?? 0
          if (units > operationRemaining) {
            return [failAllowance("operation"), state]
          }

          const nextAvailable = state.available - units
          const nextRemaining = operationRemaining - units
          const operations = new Map(state.operations).set(
            operationId,
            nextRemaining,
          )

          return [
            Effect.succeed(Math.min(nextAvailable, nextRemaining)),
            { ...state, available: nextAvailable, operations },
          ]
        },
      ),
    )

  return { exhausted, remaining, consume }
}

export const openQuantum = (
  session: Session,
  pool: WorkPool,
  agent: Lease["agent"],
  dispatch: Dispatch,
): Effect.Effect<Quantum, AllowanceError | ClaimError> =>
  Effect.gen(function* () {
    const blocked = sessionBoundary(session)
    if (blocked) return yield* failAllowance(blocked)

    const lease = yield* pool.claim(agent, dispatch)
    const rootOperationId = 0

    const stateRef = yield* Ref.make<QuantumState>({
      available: lease.units,
      closed: false,
      nextOperationId: 1,
      operations: new Map([[rootOperationId, lease.units]]),
    })

    const quantum = createAllowance(session, stateRef, rootOperationId)

    const operation: Quantum["operation"] = units => {
      if (!isPositiveUnits(units)) return failAllowance("invalid_units")

      return Effect.flatMap(quantum.exhausted, stop => {
        if (stop) return failAllowance(stop)

        return Ref.modify(stateRef, state => {
          const id = state.nextOperationId
          const operations = new Map(state.operations).set(id, units)

          return [
            createAllowance(session, stateRef, id),
            { ...state, nextOperationId: id + 1, operations },
          ]
        })
      })
    }

    const settle: Quantum["settle"] = result =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const used = yield* Effect.flatten(
            Ref.modify(
              stateRef,
              (
                state,
              ): [Effect.Effect<number, AllowanceError>, QuantumState] => {
                if (state.closed) return [failAllowance("closed"), state]

                return [
                  Effect.succeed(lease.units - state.available),
                  { ...state, closed: true },
                ]
              },
            ),
          )

          return yield* pool
            .release(lease, { kind: result, used })
            .pipe(
              Effect.onExit(exit =>
                Exit.isFailure(exit)
                  ? Ref.update(stateRef, state => ({ ...state, closed: false }))
                  : Effect.void,
              ),
            )
        }),
      )

    return {
      ...quantum,
      operation,
      settle,
    }
  })
