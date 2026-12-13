---
name: idiomatic-functional-programming-inspector
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
description: "Inspect functional programming rules for any FP-leaning source (`.rs`/`.ts`/`.tsx`/`.nu`/`.nix`)."
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
