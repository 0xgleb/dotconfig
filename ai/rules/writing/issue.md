# Issues

A GitHub issue defines one concrete, independently deliverable product problem
and its desired outcome.

## Rules

- **Product problem, not process:** Describe the user/system problem, affected
  interface, and acceptance criteria -- never agent review steps, delivery
  plans, workflow IDs, or process journals.
- **One deliverable per issue:** Split fixes that can be completed and accepted
  independently into separate flat issues. Use parent/sub-issue hierarchies only
  when explicitly authorized.
- **Use the issue template:** Follow the repository's issue template when
  present (for example `Outcome` / `Interface` / `Acceptance criteria`). Never
  use a PR `Motivation` / `Solution` structure for an issue.
- **Show the contract:** Apply
  [interface-driven development](../architecture.md#interface-driven-development)
  in `Interface`. Show what each caller can rely on, not a list of components or
  the steps an adapter takes.
- **Stable code references:** Refer to code by module, type, or function name
  rather than brittle line numbers.
- **Clean formatting:** Keep each paragraph or list item on one source line (no
  hard-wrapped prose) with blank lines between paragraphs.
- **Audience-safe content:** Publish neutral technical substance only. Exclude
  personal details, private conversation quotes or attribution, credentials, and
  raw internal logs.
