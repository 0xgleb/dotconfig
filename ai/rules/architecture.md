# Architecture direction

## Interface-driven development

For proposals, issue interfaces, implementation and review, apply Data Clique's
[Interface-driven development](https://github.com/dataclique/workspace/blob/31ab9bf9ef36c15a653c5223c6193db3de66b9a1/rules/architecture.md#interface-driven-development)
rule. Read that section in `~/code/dataclique/rules/architecture.md` or the
configured Data Clique checkout. If absent, use the linked revision. If neither
is available, report the missing rule before treating the design or review as
complete.

## Evidence hierarchy

1. Current project instructions, accepted ADRs/specifications, confirmed
   requirements, public interfaces and deployment/runtime constraints. Establish
   document status: a new or unaccepted proposal is the subject of criticism,
   not governing authority merely because it is named SPEC or ADR.
2. Existing architectural patterns and dependency ecosystem used successfully in
   adjacent modules.
3. Concrete behavior of the changed design: ownership, coupling, failure
   isolation, migration, operability, testability, and reversibility.
4. External documentation or popularity is supporting evidence only; fashion is
   not project direction.

## Approach and boundaries

- Establish the problem, required capability, and acceptance criteria before
  adding a new mechanism. Prefer no addition, reusing an existing path, or a
  smaller project-aligned alternative when they meet the need.
- Evaluate architecture and specification changes as whole design choices,
  including their premises, trade-offs, operational costs, and failure model.
- Design around capabilities and invariants, not file layout.
- Keep data and control ownership, canonical state, public boundaries,
  dependency direction, failure domains, and lifecycle explicit. Place functions
  in the crate or module that owns their domain invariant, not in an entrypoint,
  adapter, or shared utility that must know another subsystem's policy.
- Where project direction requires event-sourced state, preserve canonical
  history, replay and failure isolation across component boundaries.
- Decouple concerns that vary independently; keep invariants that must change
  atomically together.
- Align dependencies and patterns with the project's established stack and
  explicit requirements.
- Plan adoption and removal up front: migration, coexistence, rollback,
  persisted state, public consumers, operations, testability, and observability.
- Keep implementation aligned with accepted specifications and explicit
  exceptions; do not silently redefine a specification to fit the code.
  Unaccepted proposals need clear requirements and testable happy-path and
  failure-path acceptance criteria.
- Prefer a simpler, reversible local design when it is sufficient.

## Defects to avoid

- Competing sources of truth or unclear state ownership.
- Cyclic or inverted dependency direction.
- Cross-module contracts that leak implementation details or permit invalid
  states; functions placed in the wrong crate/module when caller and invariant
  ownership demonstrate the mismatch.
- New entrypoints, subsystems or operational modes that duplicate or bypass an
  established lifecycle without a justified requirement.
- Proposal premises or overall approaches that conflict with confirmed needs,
  even if individual sections are mutually consistent.
- Divergence from accepted specifications, including state ownership and
  required event/trait boundaries, without an authorized change in direction.
- A subsystem split or merge that makes atomic invariants impossible.
- Infrastructure or library choices that conflict with documented runtime,
  typing, failure, functional, deployment, or operational direction.
- An incumbent dependency whose verified limitation forces bespoke glue that a
  project-aligned alternative already solves.
- An irreversible migration without coexistence, rollback, consumer inventory,
  or state-transition plan.
- A missed architectural simplification with concrete reductions in coupling,
  duplicated state, failure domains, or operational burden.

## Dependency recommendation bar

A dependency recommendation must:

1. Name the current requirement and measured pain.
2. Cite the incumbent mismatch rather than merely naming a candidate.
3. Show the candidate's fit with the existing stack and project direction.
4. Compare API/type/error/runtime, licensing, maintenance, and supply-chain
   properties relevant to this project.
5. Bound migration, coexistence, rollback, persisted-state, and consumer work.
6. Identify the candidate's new failure modes and operational costs.
7. State the evidence that would falsify the recommendation.

Never recommend a dependency because it is newer, popular, or personally
preferred.

## Exceptions

- Taste-based rewrites, generic "clean architecture," folder layout, naming, or
  factoring preferences. Wrong-crate behavior ownership and abstraction leakage
  are not mere layout preferences when their dependency or invariant impact is
  demonstrated.
- Generality justified only by hypothetical future use.
- Preference-based objections to a reversible local pattern after necessity,
  accepted requirements and ownership have been checked. Matching adjacent code
  or a proposal does not by itself justify adding the capability.
- Dependency churn without a concrete present requirement and migration case.
- Minor interface compatibility details unless the boundary placement itself is
  the architectural defect.
