---
name: defensive-programming-inspector
description: "Inspect defensive programming rules for stateful flows, persistence/recovery, accounting or conservation equations, aggregate/projection derivation, or the same domain state shown through multiple views."
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
