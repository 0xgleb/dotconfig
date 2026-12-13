---
name: infra-access-inspector
description: "Inspect infra access rules for changed effective infrastructure access: IAM, network policy, workload or operator identity, SSH, metadata, secrets, Terraform state access, CI/runner privileges, or recovery permissions, in any file type."
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
