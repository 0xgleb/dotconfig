import { Data, Effect, Either } from "effect"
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

interface Quantum extends Allowance {
  /** Limit an operation without increasing the shared reservation. */
  readonly operation: (
    units: number,
  ) => Effect.Effect<Allowance, AllowanceError>
  /** Settle the lease at a safe boundary, charging only actual service. */
  readonly settle: (
    result: "completed" | "yielded",
  ) => Effect.Effect<Receipt, ReleaseError | AllowanceError>
}

interface Session {
  /** Existing session runtime checks the inherited deadline and cancellation. */
  readonly admit: () => Either.Either<unknown, { readonly code: string }>
}

const failure = (code: AllowanceError["code"]) =>
  Effect.fail(new AllowanceError({ code }))

const positive = (units: number) => Number.isSafeInteger(units) && units > 0

const sessionBoundary = (session: Session) => {
  const decision = session.admit()
  if (Either.isRight(decision)) return undefined
  return decision.left.code === "expired" || decision.left.code === "closed"
    ? ("session" as const)
    : ("session_unavailable" as const)
}

export const openQuantum = (
  session: Session,
  pool: WorkPool,
  agent: Lease["agent"],
  dispatch: Dispatch,
): Effect.Effect<Quantum, AllowanceError | ClaimError> =>
  Effect.gen(function* () {
    const blocked = sessionBoundary(session)
    if (blocked) return yield* failure(blocked)
    const lease = yield* pool.claim(agent, dispatch)
    let available = lease.units
    let closed = false

    const budget = (limit: number): Allowance => {
      let remaining = limit
      const exhausted: Allowance["exhausted"] = Effect.suspend(() => {
        if (closed) return failure("closed")
        const stop = sessionBoundary(session)
        if (stop === "session_unavailable") return failure(stop)
        return Effect.succeed<Exhaustion | undefined>(
          stop ??
            (available === 0
              ? "quantum"
              : remaining === 0
                ? "operation"
                : undefined),
        )
      })
      return {
        exhausted,
        remaining: () =>
          Effect.map(exhausted, stop =>
            stop ? 0 : Math.min(available, remaining),
          ),
        consume: units =>
          Effect.suspend(() => {
            if (!positive(units)) return failure("invalid_units")
            if (closed) return failure("closed")
            const stop = sessionBoundary(session)
            if (stop) return failure(stop)
            if (units > available) return failure("quantum")
            if (units > remaining) return failure("operation")
            available -= units
            remaining -= units
            return Effect.succeed(Math.min(available, remaining))
          }),
      }
    }

    const quantum = budget(lease.units)
    return {
      ...quantum,
      operation: (units: number) =>
        Effect.flatMap(quantum.exhausted, stop => {
          if (stop) return failure(stop)
          if (!positive(units)) return failure("invalid_units")
          return Effect.succeed(budget(units))
        }),
      settle: (
        result: "completed" | "yielded",
      ): Effect.Effect<Receipt, ReleaseError | AllowanceError> =>
        Effect.uninterruptible(
          Effect.suspend<Receipt, ReleaseError | AllowanceError, never>(() => {
            if (closed) return failure("closed")
            closed = true
            return pool
              .release(lease, {
                kind: result,
                used: lease.units - available,
              })
              .pipe(
                Effect.tapError(() =>
                  Effect.sync(() => {
                    closed = false
                  }),
                ),
              )
          }),
        ),
    }
  })
