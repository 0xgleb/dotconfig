---
name: Product issue
about: Define one outcome, its interface, and observable acceptance criteria.
---

## Outcome

<!-- What problem does this solve, and what becomes possible when it is done?
     Keep one independently deliverable outcome. State meaningful scope limits
     and link governing specifications or decisions where relevant. -->

## Interface

<!-- Name the caller and the component that owns the contract. Show the interface
     itself, not a prose inventory of its parts. Label it existing, changed,
     or proposed. Use the interface's native syntax in a fenced code block:
     - Config or schema: a valid, representative document (TOML, YAML, JSON,
       etc.) with actual keys and sample values. State required fields,
       types, allowed values, defaults, and invalid-input behavior.
     - Function or tool: a typed signature or typed sketch, including
       parameter, return, and error types. A single short typed signature
       can be inline; use a block for multi-line or related signatures.
     - CLI, event or wire API: show command usage, a payload, or a schema;
       specify outputs and failure behavior.
     Cover each key integration boundary the issue touches, not just the new
     surface. Identify its caller and owner, then show their shared contract:
     the actual command, typed signature, config, event, or payload, with
     relevant errors. For an unchanged dependency, link its declaration and
     show the exact operation, fields or subset this issue uses.
     Link the declaration for an existing interface. Specify relevant side
     effects, identity, and retry behavior. Label unresolved details rather
     than inventing a contract. Describe what callers can rely on, not how
     to implement it. -->

## Acceptance criteria

<!-- List observable conditions that establish the outcome and interface work.
     Cover the normal path and relevant failures, prohibited effects and recovery.
     State what must hold, not a checklist of implementation activities. -->
