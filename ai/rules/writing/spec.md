# Specifications

A specification must establish that the proposed approach is justified, then
make its contracts and prose coherent for a first-time reader. A clear,
internally consistent spec can still describe an unnecessary or misplaced
capability.

## Rules

- **Status and authority:** Make clear whether the document is accepted
  direction, a proposal, or a mix. Distinguish settled requirements, examples,
  research findings, deferred capabilities, and open questions. Presence in the
  repo does not establish adoption.
- **Necessity and approach:** Establish the problem and why existing mechanisms
  or a smaller alternative cannot solve it. Respect settled user decisions; do
  not bless an unjustified subsystem with prose polish.
- **Architectural fit:** Apply [architecture rules](../architecture.md) to
  ownership, abstraction boundaries, module/crate placement, and project
  direction. Do not rewrite a spec merely to match an accompanying
  implementation.
- **Structure and audience:** Present concepts in dependency order so a
  first-time reader does not hit undefined terms or buried contracts.
- **No bloat or meta-commentary:** Keep one authoritative home for each rule.
  Remove dialogue history, agreement banners, editing instructions,
  self-evaluation, and redundant status narration. Preserve status only where it
  changes authority or technical meaning.
- **No decision residue:** Remove discarded discussion and rejected alternatives
  retained as fake requirements. Keep negative statements only when they define
  an operative boundary, safety property, or meaningful deferred capability.
- **Consistent terminology and representation:** Use one term per concept across
  definitions, rules, examples, types, and tables. Format concrete code entities
  (tools, commands, APIs, types, identifiers) as inline code; keep domain
  concepts in prose. Use prose when an exact schema is not yet chosen rather
  than mixing partial pseudo-code with authoritative types.
- **Complete contracts and acceptance criteria:** Cover ownership,
  inputs/outputs, state transitions, ordering, failure and recovery,
  dependencies, and resource/accounting boundaries without contradictions or
  gaps that force an implementer to invent policy. Requirements must be testable
  through real success and failure paths.
- **Minimal examples:** Include only scenarios that resolve a real ambiguity or
  expose distinct requirements.
- **Preserve titles and open questions:** Keep an existing H1 title unchanged
  unless explicitly asked to change it. Represent genuine design choices as
  explicit open questions with context rather than inventing policy.
