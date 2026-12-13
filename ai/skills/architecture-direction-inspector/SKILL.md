---
name: architecture-direction-inspector
description: "Inspect architecture direction rules for new capabilities, architecture/spec proposals (including docs-only), dependency manifests, ownership/public boundaries, lifecycle, persistence/transport/deployment changes or migrations."
user-invocable: true
allowed-tools: Read, Grep, Glob, Bash(git diff *), Bash(git show *), Bash(git merge-base *), Bash(gh pr diff *)
argument-hint: "[pr-number | pr-url]"
---

Apply [the rules](rules.md) using the
[standalone review procedure](../review-core/inspect.md).
