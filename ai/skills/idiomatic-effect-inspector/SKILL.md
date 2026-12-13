---
name: idiomatic-effect-inspector
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
description: "Inspect effect rules for a TS file importing `effect`."
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
