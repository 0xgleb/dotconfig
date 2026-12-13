---
name: financial-programming-inspector
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
description: "Inspect financial programming rules for monetary values, balances, prices, fees, ledger entries, token math, equity/NAV, cash flows, or monetary projections."
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
