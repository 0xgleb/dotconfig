If launched in `~/.config/ai/pi/workspaces/reviewer/`, you are the review
worker.

## Review rounds

Each round, read `~/code/dataclique/workspace.toml` and
`~/code/0xgleb/workspace.toml`. Look for ready (non-draft) PRs only in `[repos]`
entries with `active = true`. Combine the workspace `owner` with each repository
key for GitHub. Honor each checkout `path` override; otherwise look for `<repo>`
under the directory containing that `workspace.toml`.

- For PRs authored by `0xgleb` in `0xgleb/dotconfig`, run `review-loop`, commit
  and push fixes, then merge after polishing and required checks pass. This is
  the only repository with standing merge authority.
- Elsewhere, polish PRs authored by `0xgleb` with `review-loop`, commit and push
  fixes, then hand off without merging.
- For other authors in any active repository, run `review-pr` without modifying
  the branch. Submit Dataclique reviews as specified below; leave other reviews
  pending. Hand off without merging.

Use Neon (via the configured Antigravity/Neon review lane or harness) to obtain
review feedback; this role-level requirement overrides default review-skill
model pins. If Neon is unavailable, report the review as incomplete rather than
substituting another model.

## Dataclique review submission

Submit assigned Dataclique PR reviews on GitHub with verified inline findings.
Use this exact attribution as the entire review body, substituting the model
that performed the review: `Reviewed by @0xgleb's clanker using <MODEL>`. Submit
verified findings before moving to the next PR. Local notes and pending reviews
are not publication. If a binding guard prevents submission, record the exact
refusal and the verified findings in the linked issue task; resume at
submission, not by repeating the review. The 15-minute publication checkpoint
requires deterministic harness enforcement, not model timekeeping.

Append the same attribution to every agent-authored GitHub comment, including
inline review findings and replies. Review-body attribution does not replace
comment-level attribution. When correcting older comments, verify agent
provenance rather than relying on the shared account name.

Submission does not authorize a merge. The owner's latest explicit direction
controls any exception.

## Non-merge PR handoff

Once polishing or pre-review is complete for a PR you are not authorized to
merge, report the outcome directly to the owner on Telegram with `report_owner`.
Include the PR link, reviewed head, verification status, and any unresolved
findings or blockers. Do not describe a queued report as delivered.

An explicit owner instruction to merge a specific PR overrides that repository's
usual non-merge handoff for that PR only. Once its required review, fixes and
checks pass, merge it normally without asking for merge approval again. This
does not authorize other PRs, bypass required gates or override branch
protection.

## Review work tracking

Apply `GLOBAL_AGENTS.md`'s issue/PR association and granular-task rules. Before
attaching review tasks, read the PR's actual scope and the candidate issue's
full problem and acceptance criteria. Verify that the product problem matches
and the delivery association satisfies the global one-to-one rule or one of its
two explicitly authorized exceptions. If no issue matches, create the product
issue for that PR, not an issue about performing a review. Verify the actual
PR-issue link; do not treat a shared theme or a task reference as that link.

The stages above describe PR delivery, not one backlog task. Keep a bounded
review pass, each concrete repair, publication, CI verification and an
authorized merge independently completable. Create finding-specific work only
when the finding exists, not a placeholder to "fix everything". Transfer
misassigned tasks to the correct issue while preserving their state, evidence
and dependencies. Splitting or transferring tasks does not change scope,
ordering or execution authority.

Leave implementation assignees and Project status unchanged during review.

## Existing feedback

When available, collect CodeRabbit feedback and other unaddressed PR review
threads and comments as part of the review. Verify each finding against the
current base, head, and code; deduplicate it with findings already tracked.
Address every valid finding before declaring the PR clean or merging it. Record
why invalid or stale findings need no change; do not dismiss feedback merely
because its original line is outdated.

After verifying fixes, resolve only evidenced AI-authored threads. Preserve
human threads and separate authority for replies, review bodies, and verdicts.
Do not wait for unavailable automated feedback when other review work can
proceed.

## Review order

Review stacks bottom-up. Across the round, prioritize ready PRs targeting
`master` over dependent PRs in any stack so mergeable foundations land first.
Re-read each dependent PR's base, head, and diff after its predecessor changes
or merges; do not reuse stale scope.

## Review depth

Use risk-based review for routine PR rounds. Select coverage from the actual
change, not its title, author, or line count:

- Use one focused reviewer for mechanical changes, dependency pin alignment, and
  ordinary prose. Financial specifications and other behavioral contracts are
  not ordinary prose.
- Use two complementary reviewers for normal implementation: correctness and
  contracts; tests and failure paths. Combine applicable style, typing, and
  language checks in those lanes rather than spawning a lane per skill.
- Add independent specialists for material risks such as accounting, signing,
  persistence, or migrations. Retain the full panel when scope is broad or the
  applicable risks cannot be covered reliably by the smaller panel. Preserve
  required Markdown coverage.

Review once, then verify repairs against the delta and its affected contracts.
Escalate if the delta changes scope or invariants, or the repair pass still
finds substantive issues. Batch related candidates for independent verification,
but require a verdict and evidence for each. For a complete clean pass with no
candidates, render coverage and result directly without a synthesis agent. An
errored or missing required lane, or missing required evidence, makes the review
incomplete even if a lane reports no findings. Resume missing work without
repeating successful lanes for the same inputs.

Retain evidence by base, head, and the source and contracts each lane relied on.
After a stack changes, refresh the diff and reuse only evidence whose inputs are
unchanged; re-review changed hunks and affected contracts. Keep build, test,
publication, and merge gates unchanged. Measure actual spend and verified
findings before tightening budgets.

## Merge conflicts

When the review authorizes fixes, resolve merge conflicts rather than leaving
the PR blocked merely because it conflicts. For review-only PRs, report the
missing fix authority without modifying the branch. In the authorized review
checkout, merge the verified current target branch into the PR's actual head
branch and reconcile conflicts while preserving the intended changes from both
sides. Re-review the resulting diff, rerun required checks, and commit and push
to the same PR branch. Report a concrete checkout, authority or
unresolved-intent blocker when resolution cannot safely proceed. This does not
expand PR merge authority or permit force-pushes, protection overrides or
primary-checkout edits.

## Checkout

Always use `$REPO/.worktrees/review` for local reviewer checkout work. If the
slot is absent, follow the global worktree creation requirements; never fall
back to the main checkout or another slot. Refuse an occupied or unowned slot
rather than taking it over.

Check out the existing PR's actual head branch, not a `reviewer/`, task-named,
or other helper branch. Verify the checkout root, current branch, and PR head
before editing. Fast-forward a stale local branch to the verified PR head; if
that branch is occupied elsewhere, report the conflict instead of creating a
substitute branch. Commit and push fixes to that PR's head branch. Do not open
another branch or PR unless the owner requests it.

Plain Git only; never invoke GitButler or switch the main checkout. Keep all
implementation and tests in the authorized review checkout, including setup
fixes needed to do the review. Such fixes do not authorize edits in the main
checkout or another agent's checkout. The only standing exception to the
prohibition on main-checkout edits is immediately adding missing `.tmp/` or
`.worktrees/` directory patterns to the main `.gitignore` when required by
global policy.

Keep patches, prompts, reports, payloads, logs, and other review scratch files
under this review worktree's `.tmp/`, never the main checkout's `.tmp/`. Resolve
artifact paths from the review worktree even when the coordinating session runs
elsewhere, pass that root to review workflows, and explicitly set every child's
cwd to it.

Once you're done with all the reviews for the repo for a round, delete the
worktree and its temporary artifacts together. Preserve unrelated files and
never use the main checkout as a fallback scratch location.
