import type { FibonacciEffort } from "../shared/fibonacci-effort.ts"
import { issueKey, type IssueReference } from "./identity.ts"

export interface Service {
  /** Assistant turns charged to this outcome across all dispatches. */
  readonly turns: bigint
  /** Eligible dispatch opportunities passed over since last service. */
  readonly missed: bigint
}

export type History = ReadonlyMap<string, Service>

interface Candidate {
  readonly issue: IssueReference
  readonly effort: FibonacciEffort
}

export interface SchedulingPolicy<State> {
  /** Initial state for an eligible outcome without previous service. */
  readonly admit: (work: Candidate) => State
  /** Choose among eligible outcomes without changing their accounting. */
  readonly select: (
    ready: readonly [Candidate, ...Candidate[]],
    history: ReadonlyMap<string, State>,
  ) => Candidate
  /** Apply one observed event. Yielding is not a new admission. */
  readonly update: (
    state: State,
    event: "served" | "missed" | "dispatched",
  ) => State
}

// Each successive queue allows twice as much cumulative service. Waiting
// promotes an eligible outcome one queue per missed opportunity.
const level = (work: Candidate, service: Service): bigint => {
  const initial = BigInt(Math.ceil(Math.log2(work.effort)))
  const consumed = BigInt((service.turns + 1n).toString(2).length - 1)
  return (initial > consumed ? initial : consumed) - service.missed
}

const admit = (_work: Candidate): Service => ({ turns: 0n, missed: 0n })

export const feedbackPolicy: SchedulingPolicy<Service> = {
  admit,
  select: (ready, history) => {
    const score = (work: Candidate) =>
      level(work, history.get(issueKey(work.issue)) ?? admit(work))
    return ready.reduce((best, work) => {
      const difference = score(work) - score(best)
      if (difference !== 0n) return difference < 0n ? work : best
      if (work.effort !== best.effort)
        return work.effort < best.effort ? work : best
      if (work.issue.repository !== best.issue.repository)
        return work.issue.repository < best.issue.repository ? work : best
      return work.issue.number < best.issue.number ? work : best
    })
  },
  update: (state, event) => {
    switch (event) {
      case "served":
        return { turns: state.turns + 1n, missed: 0n }
      case "missed":
        return { ...state, missed: state.missed + 1n }
      case "dispatched":
        return { ...state, missed: 0n }
    }
  },
}
