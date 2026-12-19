---
name: gitbutler-policy
description: Apply Gleb's repository topology, whole-workspace GitButler publication, stack linearization, workspace cleanup, mixed-hunk isolation, and bounded recovery or push fallback rules. Use for VCS synchronization, branch stacking, workspace cleanup, or GitButler recovery in GitButler-managed repositories.
---

# GitButler Operational Policy

Use [gitbutler](../gitbutler/SKILL.md) for `but` command syntax. This skill
defines how GitButler and plain-Git workflows are applied across repositories.

## Topology and default publication

- GitButler is valid only in a repository's main worktree. Detect the current
  Git topology before invoking `but`; in every linked, isolated, scratch, or
  non-main worktree, use plain Git for both reads and writes and never probe or
  initialize GitButler.
- In a verified GitButler-managed main worktree, default to whole-workspace
  publication: `but pull` everything, resolve all resulting conflicts, then bare
  `but push` across the workspace's branches and stacks. Do not routinely push
  named branches or selected stacks. Serialize with other writers.
- Keep commits scoped by purpose, including Gleb and peer edits under workspace
  publication ownership; do not sweep unrelated changes into the same commit.
- A force push within assigned publication scope needs no separate approval when
  a concrete reason justifies rewriting history (for example, rebasing a
  published stack after its base lands). Verify expected remote tips and
  replacement history, preserve others' work, and use a lease-checked update for
  plain-Git pushes; never use unrestricted plain-Git `--force`.
- For routine `but pull` rebases in a GitButler-managed main worktree, bare
  `but push` (including `--with-force`, without `--skip-force-push-protection`)
  is exempt from the plain-Git `--force-with-lease` requirement once
  `but push --dry-run` shows no unexpected upstream overwrites. If a remote tip
  moved, stop and reconcile rather than overwriting it.

## Stacking and diff hygiene

- **Review diffs must not duplicate changes.** Each change has one owning PR.
  Check the diff GitHub presents against each PR's base: dependent PRs show only
  their own changes, and independent PRs do not repeat the same patches. If an
  unapproved change appears in multiple open PRs, restructure the stack before
  continuing or requesting review.
- Model the dependency graph before stacking. Linearize converging unmerged
  prerequisites in dependency order, placing each prerequisite once and the
  consumer above them. Keep unrelated work on the workspace target. The
  publishing worker owns restacking, updating PR bases, and verifying each
  GitHub diff after every push.
- Before a whole-workspace update, checkpoint and unapply unrelated paused or
  blocked stacks if no one is actively using them. If another worker needs a
  stack applied, leave it alone and use the independent-publication exception.

## Workspace cleanup

Cleanup is a publication assignment. Batch by operation across the workspace:
group changes by purpose, match or create issues, commit to separate branches,
push, then open or update linked PRs. Preserve normal hooks and continue with
independent scopes if one is blocked. Fix only mechanical publication failures
such as formatter rewrites; leave implementation repairs to a separate
assignment. Keep incomplete or failing work in draft. Finish with no pending
project changes, all intended commits on their remote branches, and every scope
covered by a PR.

## Preauthorized exceptions

None of these exceptions authorize merging, bypassing hooks or branch
protections, discarding peer work, or unrelated rewrites. Return to the normal
whole-workspace `but pull` / resolve / bare `but push` workflow immediately
afterward.

- **Mixed-hunk isolation:** When GitButler cannot split a mixed hunk within
  authorized publication scope, temporarily replace dirty files with scoped
  candidates or use a temporary local Git clone under ignored `.tmp/` without
  asking again. Keep a verified recovery copy of original files and index until
  all changes are accounted for, run normal hooks, reconcile moved tips, verify
  the combined changes, return to GitButler, and remove the temporary clone.
- **Independent-publication exception:** If an unrelated branch or stack blocks
  whole-workspace publication, publish only the smallest independent branch or
  stack with `but push <branch>` after confirming via `but push --dry-run` that
  blocked refs are excluded and no unpublished dependency is missing.
- **GitHub Update branch:** Within assigned PR scope, GitHub's normal
  history-preserving Update branch operation is standing-authorized. Bind the
  request to the verified PR, base, and expected head, then reconcile into
  GitButler with `but pull`.
- **GitButler recovery exception:** When GitButler demonstrably cannot recover
  its managed main workspace or reconcile an assigned branch, use the smallest
  necessary local plain-Git operation in the same checkout (preserving pending
  edits, index, and applied branch list; merging target into the issue branch
  with normal hooks), then restore workspace branches and return to GitButler.
- **Assigned-ref publication exception:** When GitButler cannot safely publish
  an authorized ref (for example, its preview includes unrelated refs), push
  only the assigned ref with plain Git and normal hooks, verifying commit,
  scoped diff, and live remote tip (using `--force-with-lease=<ref>:<tip>` if a
  rewrite is required).
- **Corrective-publication exception:** If GitButler demonstrably rewinds a
  published branch or publishes internal conflict-storage history, restore that
  branch's last verified valid tip with a narrowly scoped plain-Git
  `--force-with-lease=<ref>:<incorrect-tip>` push after preserving newer work
  and reconciling locally.
