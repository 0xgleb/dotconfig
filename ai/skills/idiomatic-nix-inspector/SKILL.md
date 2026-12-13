---
name: idiomatic-nix-inspector
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
description: "Inspect nix rules for `.nix`."
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
