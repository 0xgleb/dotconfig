# Architecture direction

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

## Challenge the approach, then map the architecture

- Establish the problem, required capability and acceptance evidence before
  accepting the proposed mechanism. Compare the design with no addition, reuse
  of an existing path and a smaller project-aligned alternative. Explain when
  the addition should be rejected rather than polished.
- Review architecture/spec proposals as whole design choices, including their
  premises, trade-offs, operational costs and failure model. A coherent proposal
  can still solve the wrong problem or introduce an unjustified subsystem.
  Review does not adopt the proposal or authorize an alternative implementation.
- Identify capabilities and invariants, not file layout.
- Map data and control ownership, canonical state, public boundaries, dependency
  direction, failure domains, and lifecycle. Trace representative callers to
  check that functions live in the crate/module owning their domain invariant,
  not in an entrypoint, adapter or shared utility that must know another
  subsystem's policy.
- Check abstraction depth and leakage: can callers use the domain contract
  without knowing storage, transport, runtime or concrete implementation
  details? Examine argument/result types, trait/interface boundaries, duplicate
  policy and pass-through layers, not just dependency arrows.
- Where project direction requires event-sourced state, ports or traits, verify
  the actual integration and boundary ownership. Flag bypasses with their
  consequences for canonical history, replay, failure isolation or testability.
  Do not demand a trait for every function or introduce generic infrastructure
  without a present boundary or requirement.
- Ask whether things that vary independently are coupled, or things that must
  change atomically are split.
- Compare the chosen dependency or pattern with the project’s established stack
  and explicit requirements.
- Trace adoption and removal: migration, coexistence, rollback, persisted state,
  public consumers, operations, testability, and observability.
- Compare implementation with accepted specifications and explicit exceptions.
  Do not silently redefine the specification to fit the code. For an unaccepted
  proposal, challenge its requirements and testable happy-path/failure-path
  acceptance criteria instead of demanding tests for nonexistent implementation.
- Test the strongest counter-hypothesis: the local design may be intentionally
  simpler, reversible, and sufficient.

## What to flag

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
  typing, failure, functional-programming, deployment, or operational direction.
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
3. Show the candidate’s fit with the existing stack and project direction.
4. Compare API/type/error/runtime, licensing, maintenance, and supply-chain
   properties relevant to this project.
5. Bound migration, coexistence, rollback, persisted-state, and consumer work.
6. Identify the candidate’s new failure modes and operational costs.
7. State the evidence that would falsify the recommendation.

Never recommend a dependency because it is newer, popular, or personally
preferred.

## What not to flag

- Taste-based rewrites, generic “clean architecture,” folder layout, naming, or
  factoring preferences. Wrong-crate behavior ownership and abstraction leakage
  are not mere layout preferences when their dependency or invariant impact is
  demonstrated.
- Generality justified only by hypothetical future use.
- Preference-based objections to a reversible local pattern after necessity,
  accepted requirements and ownership have been checked. Matching adjacent code
  or a proposal does not by itself justify adding the capability.
- Dependency churn without a concrete present requirement and migration case.
- Interface compatibility details owned by `interface-lifecycle` unless the
  boundary placement itself is the architectural defect.
