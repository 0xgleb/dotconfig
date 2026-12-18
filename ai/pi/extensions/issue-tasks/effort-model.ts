import { Data, Effect, Option, Schema } from "effect"
import {
  isFibonacciEffort,
  type FibonacciEffort,
} from "../shared/fibonacci-effort.ts"

const configuration = Schema.Struct({
  /** Provider-qualified model that executed the work. */
  model: Schema.NonEmptyTrimmedString,
  /** Pi reasoning level at execution. */
  thinking: Schema.Literal(
    "off",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ),
  /** Full Dotconfig Git revision used for the run. */
  dotconfig: Schema.String.pipe(Schema.pattern(/^[0-9a-f]{40}$/u)),
})

const completion = Schema.Struct({
  /** Stable identifier of this completed execution, not a step ID. */
  id: Schema.UUID,
  /** Estimate recorded before any feedback or decomposition. */
  effort: Schema.Number.pipe(Schema.filter(isFibonacciEffort)),
  /** Configuration responsible for the observed service. */
  configuration,
  /** Assistant turns charged by the scheduling policy, excluding waiting. */
  turns: Schema.BigIntFromSelf.pipe(Schema.nonNegativeBigInt()),
  /** External waiting in milliseconds, retained separately from service. */
  waitingMs: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
})

export class ObservationError extends Data.TaggedError("ObservationError")<{
  /** A malformed observation or inconsistent replay cannot alter predictions. */
  readonly code: "invalid" | "conflict"
}> {}

interface Prediction {
  /** Number of matched completed executions. */
  readonly samples: number
  /** Mean observed service rounded up to a whole turn, not a deadline. */
  readonly turns: bigint
}

interface EffortModel {
  /** Record one completed execution, accepting identical replay. */
  readonly observe: (input: unknown) => Effect.Effect<void, ObservationError>
  /** Only exact estimate and configuration matches inform this prediction. */
  readonly predict: (
    effort: FibonacciEffort,
    agent: typeof configuration.Type,
  ) => Option.Option<Prediction>
}

const sameCompletion = Schema.equivalence(completion)
const sameConfiguration = Schema.equivalence(configuration)

export const createEffortModel = (): EffortModel => {
  const observations = new Map<string, typeof completion.Type>()

  return {
    observe: input =>
      Schema.decodeUnknown(completion)(input).pipe(
        Effect.mapError(() => new ObservationError({ code: "invalid" })),
        Effect.flatMap(row => {
          const prior = observations.get(row.id)
          if (prior)
            return sameCompletion(prior, row)
              ? Effect.void
              : Effect.fail(new ObservationError({ code: "conflict" }))
          observations.set(row.id, row)
          return Effect.void
        }),
      ),
    predict: (effort, agent) => {
      let samples = 0
      let turns = 0n
      for (const row of observations.values()) {
        if (
          row.effort !== effort ||
          !sameConfiguration(row.configuration, agent)
        )
          continue
        samples++
        turns += row.turns
      }
      if (!samples) return Option.none()
      const count = BigInt(samples)
      return Option.some({ samples, turns: (turns + count - 1n) / count })
    },
  }
}
