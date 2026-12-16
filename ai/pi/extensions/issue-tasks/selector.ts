import { Data, Effect, Either, Schema } from "effect"
import { feedbackPolicy, type History } from "./feedback.ts"
import {
  isFibonacciEffort,
  type FibonacciEffort,
} from "../shared/fibonacci-effort.ts"
import type { GitHubProjectNumberValue } from "./github-project-read.ts"
import {
  decodeIssueReference,
  issueKey,
  type IssueReference,
} from "./identity.ts"

export const MAX_ISSUE_SELECTION_CANDIDATES = 10_000

const IssuePrioritySchema = Schema.Number.pipe(
  Schema.finite(),
  Schema.positive(),
  Schema.brand("IssuePriority"),
)

export type IssuePriority = typeof IssuePrioritySchema.Type

export interface IssueSelectionEligibility {
  readonly blockers: "clear" | "blocked" | "unknown"
  readonly dependencies: "clear" | "blocked" | "unknown"
}

export interface IssueSelectionCandidate {
  readonly issue: IssueReference
  readonly state: "open" | "closed"
  readonly priority: GitHubProjectNumberValue
  readonly effort: GitHubProjectNumberValue
  readonly eligibility: IssueSelectionEligibility
}

export interface IssueAssignmentSnapshot {
  readonly scope: readonly IssueReference[]
  readonly coverage: "complete" | "incomplete"
  readonly candidates: readonly IssueSelectionCandidate[]
}

export type IssueIneligibilityReason =
  | "closed"
  | "blocked"
  | "unknown_blockers"
  | "blocked_dependencies"
  | "unknown_dependencies"

export type IssueSelectionAssessment =
  | {
      readonly kind: "eligible"
      readonly issue: IssueReference

      readonly effort: FibonacciEffort
    }
  | {
      readonly kind: "refinement"
      readonly issue: IssueReference
      readonly reason: "missing_effort"
    }
  | {
      readonly kind: "ineligible"
      readonly issue: IssueReference
      readonly reasons: readonly IssueIneligibilityReason[]
    }

export type IssueAssignmentSelection =
  | {
      readonly kind: "selected"
      readonly issue: IssueReference
      readonly assessments: readonly IssueSelectionAssessment[]
    }
  | {
      readonly kind: "none"
      readonly assessments: readonly IssueSelectionAssessment[]
    }

export class IssueSelectionError extends Data.TaggedError(
  "IssueSelectionError",
)<{
  readonly code:
    | "invalid_input"
    | "invalid_priority"
    | "invalid_effort"
    | "duplicate_issue"
    | "scope_mismatch"
    | "incomplete_snapshot"
    | "capacity"
  readonly message: string
}> {}

/**
 * Coverage is caller-attested for the explicit scope, not proof of complete
 * Project pagination. Supply every scoped issue, including ineligible rows.
 * Selection is a recommendation, not an execution grant. It neither persists
 * assignments nor replaces current scope, worker, stop or deadline checks.
 */
export const selectIssueAssignment = (
  input: unknown,
  history: History = new Map(),
): Effect.Effect<IssueAssignmentSelection, IssueSelectionError> =>
  Effect.gen(function* () {
    const candidates = yield* Either.try({
      try: () => decodeSnapshot(input),
      catch: () => selectionError("invalid_input"),
    }).pipe(Either.flatMap(result => result))
    const assessments = Object.freeze(candidates.map(assessCandidate))
    const [first, ...rest] = assessments.filter(row => row.kind === "eligible")
    if (first === undefined) return Object.freeze({ kind: "none", assessments })
    const selected = feedbackPolicy.select([first, ...rest], history)
    return Object.freeze({
      kind: "selected",
      issue: selected.issue,
      assessments,
    })
  })

const NumberInputSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("unset") }),
  Schema.Struct({ kind: Schema.Literal("number"), value: Schema.Unknown }),
)

const EligibilitySchema = Schema.Struct({
  blockers: Schema.Literal("clear", "blocked", "unknown"),
  dependencies: Schema.Literal("clear", "blocked", "unknown"),
})

const CandidateSchema = Schema.Struct({
  issue: Schema.Unknown,
  state: Schema.Literal("open", "closed"),
  priority: NumberInputSchema,
  effort: NumberInputSchema,
  eligibility: EligibilitySchema,
})

const SnapshotSchema = Schema.Struct({
  scope: Schema.Unknown,
  coverage: Schema.Literal("complete", "incomplete"),
  candidates: Schema.Unknown,
})

const EffortSchema = Schema.declare(isFibonacciEffort)

type SelectionNumber<A> =
  { readonly kind: "unset" } | { readonly kind: "number"; readonly value: A }

interface ValidatedCandidate extends Omit<
  IssueSelectionCandidate,
  "priority" | "effort"
> {
  readonly priority: SelectionNumber<IssuePriority>
  readonly effort: SelectionNumber<FibonacciEffort>
}

const selectionError = (code: IssueSelectionError["code"]) =>
  new IssueSelectionError({
    code,
    message: {
      invalid_input: "Issue assignment input has an invalid shape or identity.",
      invalid_priority: "Priority must be unset or a positive finite number.",
      invalid_effort: "Effort must be unset or positive safe Fibonacci points.",
      duplicate_issue:
        "Issue assignment input contains duplicate qualified issues.",
      scope_mismatch: "Candidates must cover the explicit issue scope exactly.",
      incomplete_snapshot:
        "Issue assignment requires a caller-complete snapshot.",
      capacity: "Issue assignment input exceeds the candidate capacity.",
    }[code],
  })

const schedulingValueError = (
  code: "invalid_priority" | "invalid_effort",
  issue: IssueReference,
  value: unknown,
): IssueSelectionError => {
  const received =
    typeof value === "number"
      ? String(value)
      : `type ${value === null ? "null" : typeof value}`

  return new IssueSelectionError({
    code,
    message: `${issueKey(issue)}: ${selectionError(code).message} Received ${received}.`,
  })
}

const decode = <A, I>(schema: Schema.Schema<A, I>, value: unknown) =>
  Schema.decodeUnknownEither(schema, { onExcessProperty: "error" })(value).pipe(
    Either.mapLeft(() => selectionError("invalid_input")),
  )

const decodeCandidate = (
  input: unknown,
): Either.Either<ValidatedCandidate, IssueSelectionError> =>
  Either.gen(function* () {
    const raw = yield* decode(CandidateSchema, input)
    const issue = yield* decodeIssueReference(raw.issue).pipe(
      Either.mapLeft(() => selectionError("invalid_input")),
    )

    const priorityInput = raw.priority
    const priority =
      priorityInput.kind === "unset"
        ? priorityInput
        : Object.freeze({
            kind: "number" as const,
            value: yield* Schema.decodeUnknownEither(IssuePrioritySchema)(
              priorityInput.value,
            ).pipe(
              Either.mapLeft(() =>
                schedulingValueError(
                  "invalid_priority",
                  issue,
                  priorityInput.value,
                ),
              ),
            ),
          })

    const effortInput = raw.effort
    const effort =
      effortInput.kind === "unset"
        ? effortInput
        : Object.freeze({
            kind: "number" as const,
            value: yield* Schema.decodeUnknownEither(EffortSchema)(
              effortInput.value,
            ).pipe(
              Either.mapLeft(() =>
                schedulingValueError(
                  "invalid_effort",
                  issue,
                  effortInput.value,
                ),
              ),
            ),
          })

    return Object.freeze({
      issue,
      state: raw.state,
      priority,
      effort,
      eligibility: Object.freeze(raw.eligibility),
    })
  })

const decodeSnapshot = (
  input: unknown,
): Either.Either<readonly ValidatedCandidate[], IssueSelectionError> =>
  Either.gen(function* () {
    const raw = yield* decode(SnapshotSchema, input)

    if (!Array.isArray(raw.scope) || !Array.isArray(raw.candidates))
      return yield* Either.left(selectionError("invalid_input"))
    if (
      raw.scope.length > MAX_ISSUE_SELECTION_CANDIDATES ||
      raw.candidates.length > MAX_ISSUE_SELECTION_CANDIDATES
    )
      return yield* Either.left(selectionError("capacity"))
    if (raw.coverage === "incomplete")
      return yield* Either.left(selectionError("incomplete_snapshot"))

    const scope = yield* Either.all(
      Array.from(raw.scope, issue =>
        decodeIssueReference(issue).pipe(
          Either.mapLeft(() => selectionError("invalid_input")),
        ),
      ),
    )
    const candidates = yield* Either.all(
      Array.from(raw.candidates, decodeCandidate),
    )
    const scopeKeys = new Set(scope.map(issueKey))
    const candidateKeys = new Set(
      candidates.map(candidate => issueKey(candidate.issue)),
    )

    if (
      scopeKeys.size !== scope.length ||
      candidateKeys.size !== candidates.length
    )
      return yield* Either.left(selectionError("duplicate_issue"))
    if (
      scopeKeys.size !== candidateKeys.size ||
      [...candidateKeys].some(key => !scopeKeys.has(key))
    )
      return yield* Either.left(selectionError("scope_mismatch"))

    return Object.freeze(candidates)
  })

const assessCandidate = (
  candidate: ValidatedCandidate,
): IssueSelectionAssessment => {
  const { issue, effort, eligibility } = candidate
  const reasons: IssueIneligibilityReason[] = []

  if (candidate.state === "closed") reasons.push("closed")
  if (eligibility.blockers === "blocked") reasons.push("blocked")
  if (eligibility.blockers === "unknown") reasons.push("unknown_blockers")
  if (eligibility.dependencies === "blocked")
    reasons.push("blocked_dependencies")
  if (eligibility.dependencies === "unknown")
    reasons.push("unknown_dependencies")

  if (reasons.length > 0) {
    return Object.freeze({
      kind: "ineligible",
      issue,
      reasons: Object.freeze(reasons),
    })
  }
  if (effort.kind === "unset")
    return Object.freeze({
      kind: "refinement",
      issue,
      reason: "missing_effort",
    })

  return Object.freeze({
    kind: "eligible",
    issue,

    effort: effort.value,
  })
}
