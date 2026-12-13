---
name: risk-management-inspector
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
description: "Inspect risk management rules for automated money paths, aggregate exposure, position sizing, payment dispatch, leverage/concentration, liquidity/capacity, drawdown, or stress controls."
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
