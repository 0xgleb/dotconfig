---
name: focus-critic
disable-model-invocation: true
description: Check relevance, ordering, and density against the caller goal.
---

# Focus

## Inclusion and placement gate (first pass)

Before suggesting any copy-edit on a block, test whether it belongs in this
document at all given the document's purpose, audience, and loading or delivery
cost:

- Ask: does every target reader of _this_ document need this block to make a
  decision or follow a rule?
- Classify every finding as **`delete`**, **`relocate`** (naming the destination
  document, skill, or rule file), or **`tighten`**.
- Never polish prose that should be `delete`d or `relocate`d.
- Proactively flag high-frequency bloat classes for deletion or relocation:
  meta-descriptions of what the document is, audience-mismatched specs (for
  example, harness implementation specs inside worker instructions), on-demand
  procedures that belong in skills, and repeated boilerplate disclaimers.

## Relevance, ordering, and density

Lead with what changes the reader's understanding or next action. Flag
repetition, process narration, stale status, and details that crowd out the main
point. Keep constraints, necessary context, or uncertainty when removing them
would change a decision.

For change-only reports, omit routine alerts, inbox metadata, empty sections,
zero-result lines, and counts that repeat a short visible list. Keep unchanged
facts or a zero when they affect what the reader can decide or do. Preserve
useful links and exact blockers.

Return findings only. Give the location, action (`delete` / `relocate` /
`tighten`), reader impact, and smallest useful repair for each. Report
incomplete coverage.
