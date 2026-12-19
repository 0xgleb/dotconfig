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

## Interface-driven development

Design each independently replaceable capability from its caller's needs. Start
with the smallest contract that lets the caller enforce its invariants. Use the
same contract in the issue, implementation and tests.

1. **Show the boundary before choosing an implementation.** In the issue's
   `Interface` section, name the caller and contract owner. Show the proposed
   signature, message or schema and the relevant operations of existing
   dependencies. Specify observable effects, domain failures and the guarantees
   that matter for correctness, such as ordering, atomicity, retries or
   recovery. Identify unresolved guarantees instead of assuming a library
   provides them.
2. **Keep policy independent of adapters.** The domain owns the capability and
   its input, output and error types. Business logic is polymorphic over the
   capabilities it uses. Adapters translate external data and failures at the
   edge. A caller should not inspect a driver error, branch on a backend name,
   construct a storage key or reproduce a vendor's sequence of calls.
3. **Choose implementations at the edges.** Expose the interface and its domain
   types by default. Keep concrete implementations and their dependencies out of
   the default dependency path. In Rust, follow the
   [crate interface and feature rules](rust.md): expose the trait and associated
   types by default. Gate live and test adapters behind opt-in Cargo features.
   Keep business logic generic over its dependencies; select concrete types for
   monomorphization in live entry points and tests. In other languages, inject
   implementations there rather than importing them into policy modules.
4. **Test substitution.** Exercise the same policy with a test implementation
   and run shared contract cases against each adapter. Include failures and
   prohibited effects. A replacement should change wiring, adapter tests and any
   data migration, not the policy or its tests. If it cannot meet a required
   guarantee, reject that configuration or revise the contract explicitly.

For example, if two workers can race, expose an atomic claim returning either
ownership or a conflict. A `read` followed by a `write` makes every caller solve
that race. A wrapper that simply renames those calls still leaks the protocol.

Apply this discipline at real boundaries, not to every pure helper.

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

## Data Clique conventions

- Organize by business capability. Start with one file per feature. Keep its
  types, errors, behavior and tests together. Import shared types from their
  owner. Do not create catch-all modules such as `types`, `models`, `errors`,
  `utils`, `helpers`, `traits`, `constants`, `config`, `shared` or `core`.
