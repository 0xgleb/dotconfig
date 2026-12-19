# Dotconfig project instructions

These workflows are specific to dotconfig. Shared global policy is defined in
`GLOBAL_AGENTS.md`.

## Pi implementation

- Use background classified workflows for parallelizable investigation, review,
  and verification. Keep parallel agents read-only; apply dependent edits
  centrally and keep processing foreground work.
- Dotconfig-owned Pi configuration and extensions belong in this repository and
  remain visible to version control. Fix the Dotconfig-owned source directly.
- Never patch build artifacts. This includes generated or compiled files,
  installed copies, and package distribution files. Change owned source and
  rebuild through the normal build instead.
- Get Gleb's explicit approval before patching external systems, including Pi
  itself or any third-party package. This applies to source patches carried in
  Dotconfig, forks, and patches applied during a build. A request to fix an
  integration is not permission to patch an external system.
- Preserve callable extension exports while any loaded runtime still depends on
  them. Test mixed-version import and call compatibility before changing live
  modules, activate the change as a coherent unit, and verify real tool
  execution after reload. Source tests alone do not prove a running session has
  migrated.

Apply the harness-guarantees and extension-reuse policies in `GLOBAL_AGENTS.md`
when changing Pi here; do not create a competing project copy of global policy.

## Harness guarantees, Pi ownership, and UI contracts

- **Codex separation:** Codex keeps its own `~/.codex/AGENTS.md` for research
  and administrative work. Do not replace it with `GLOBAL_AGENTS.md` or merge
  its rules into `GLOBAL_AGENTS.md`.
- **Harness guarantees vs LLM judgment:** Use LLMs for interpretation,
  synthesis, planning, and judgment. Put deterministic guarantees in tested
  harness code: clocks, deadlines, scheduling, timed publication checkpoints,
  notifications, answer delivery, retries, deduplication, and lifecycle/state
  invariants. Never rely on model prompts to check elapsed time, poll, or
  enforce timers.
- **Durable answer delivery & owner allowance:** Push authenticated question
  answers durably to their originating session with harness retries and
  deduplication. `ownerAllowance` is enforced by the harness as runtime control
  flow, not a task blocker or missing authorization.
- **Extension and source ownership:** Pi source, shared extensions, personal
  voice, browser control, and host configuration belong in dotconfig. Before
  extension work, inspect maintained extensions, pinned packages, and upstream
  examples. Consume upstream Pi extensions as pinned packages, never vendored
  local source; maintained forks require Gleb's authorization.
- **Skills & reload verification:** Verify harness discovery links resolve to
  `~/.config/ai/skills/` before claiming activation. After changing managed Pi
  resources, use `reload_pi`; a queued reload is not activation proof.
- **Registry roles & operational duties:** Registry roles describe explicit
  assignments and do not grant capabilities or create work. Contact another
  agent directly only when Gleb explicitly requests it. Documented operational
  duties (routine version bumps, branch publication, release builds, live-marker
  verification) run once required gates pass without asking again; this excludes
  major bumps, force operations, merges, secret access, or bypassing gates.
- **Interruption & compaction control flow:** Treat explicit user interruption
  as quiet `cancelled:user` control flow (preserve recoverable input/state; do
  not render as a red error). When Pi requests safe compaction preparation,
  persist critical state and call `safe_compaction_ready` with exact resume
  notes; a displayed tool call without a successful result was not executed.
- **Classifier guard contract:** The classifier serves Gleb's authenticated
  current request within higher-priority system/developer/tool prohibitions.
  Admit authorized actions once required preconditions are evidenced; never
  substitute preferences, re-litigate settled decisions, or invent extra gates.
  Every refusal must name the exact missing fact and accept newer verified
  evidence.
- **Tool-view renderer baseline:** Collapsed and expanded Pi tool views must
  show readable operation names, targets, and outcomes, keeping full commands
  and results accessible without hiding errors or partial completion. Track
  renderer fixes in that tool's product issue.

# Nix Style Guidelines

- **Flatten small attribute sets**: When an attrset has fewer than 3 items (1 or
  2), use dotted paths instead of nesting:

  ```nix
  # Good
  fzf.enable = true;
  fzf.enableZshIntegration = true;

  # Bad
  fzf = {
    enable = true;
    enableZshIntegration = true;
  };
  ```

- **Group related attrs**: Consolidate repeated top-level keys into a single
  block (e.g. one `programs = { ... };` instead of many `programs.foo = ...;`
  blocks)
- **nixfmt**: The repo uses nixfmt for formatting
- Put top-level Nix flags before the subcommand, for example
  `nix --accept-flake-config build .#package`. Subcommand-specific flags belong
  after their subcommand; verify unfamiliar flags before using them.

# Builds and package ownership

- `flake.nix` defines flake inputs and host configurations; `common.nix` owns
  shared packages, `darwin.nix` macOS packages and settings, `nixos.nix` NixOS
  packages and settings, and `home.nix` Home Manager programs and links.
- Build without applying with `darwin-rebuild build --flake ~/.config`; apply
  authorized configuration changes with
  `darwin-rebuild switch --flake ~/.config`. Use `nixfmt` for changed Nix files.
- Home Manager owns Neovim. Do not add `neovim` to `common.nix` or `darwin.nix`.
  Mason is disabled. Add language binaries to `programs.neovim.extraPackages` in
  `home.nix` and register their lspconfig names in `astrolsp opts.servers` in
  `nvim/lua/plugins/astrolsp.lua`; both are required.
- Do not use `rustaceanvim`. It bypasses the standard lspconfig flow and breaks
  semantic LSP actions. Rust uses rust-analyzer through standard lspconfig.
- Doom is managed declaratively via nix-doom-emacs-unstraightened. No
  `doom sync`: edit `doom/` and apply through the authorized
  `darwin-rebuild switch` workflow.
- Shared skills stay in `ai/skills/`, exposed through harness symlinks. Use
  `new-skill` to create a skill and verify its harness links, not copied
  per-harness skill directories.

# Neovim Config

## Testing requirements

After any change to nvim keybindings, mappings, or the README cheatsheet, run
the mapping tests before committing:

```bash
nvim --headless -c "luafile nvim/test_mappings.lua" -c "qa!"
```

All tests must pass. If you add, remove, or change a binding in
`lua/plugins/astrocore.lua`, update `test_mappings.lua` to match. If you change
the README cheatsheet, update the tests to match. The tests are the source of
truth for what the config should do — never commit mapping changes without
verifying them.

Common mistakes to avoid:

- Using `<Leader>SPC` instead of `<Leader><Space>` (nvim doesn't recognize the
  former)
- Overriding AstroNvim defaults without disabling them first (e.g., `<Leader>c`
  is bound to close buffer by default — must set to `false` before adding
  submappings)
- Adding a binding to the README without adding it to the config (or vice versa)

# fj — unified dev command

`fj` (aliases `f`, `j`) is a nushell module at `nushell/fj/` that is the user's
single entry point for day-to-day version control and dev chores. It dispatches
a subcommand to the right underlying tool: `git`, `but`, `gh`, or an internal
workflow (`do`, `check`, `take`, `md`). Run `fj help` for the full command list.

## VCS backend routing

Prefer GitButler for managed main worktrees and plain Git elsewhere. Stack-style
commands (`ss`, `create`, `sync`, `co`, `restack`, `mut`, …) retain compatible
aliases and route by verified topology:

- a GitButler-managed repository's verified main worktree → **`but`**
- every linked/non-main worktree → plain **`git`**
- otherwise → plain **`git`**

Never invoke GitButler outside the main worktree; detect topology before routing
instead of waiting for `but` to fail. These are shared defaults, not
organization-specific rules. Repository-local workflows remain subject to the
global managed-main publication rule and its explicit owner-approval exceptions.
Do not migrate repositories, change branches, or rewrite history merely to
select a backend.

Plain git commands (`add`, `commit`, `push`, `status`, `diff`, `log`, …) always
route to `git` regardless of backend. `gh`-backed commands (`issue`, `pr`) and
internal workflows are backend-independent.

The stack **verbs are translated**, not passed through — gitbutler has a
different vocabulary and no stack cursor. For example `fj mut` → `but amend` /
`git commit --amend`; `fj co` → `but apply` / `git checkout`; `fj create` →
`but branch new` / `git checkout -b`. Legacy verbs with no equivalent (the
`up`/`down`/`top`/`bottom` cursor moves, and on git also
`squash`/`absorb`/`move`/…) error with a clear message instead of being guessed
at. The translation tables are `but_translations` and `git_translations` in
`routing.nu`.

## Routing internals

`nushell/fj/routing.nu` holds the pure, testable routing logic:

- `fj-route ...args` — maps the invocation to `{ tool, args }` (logical routing;
  stack commands carry tool `"stack"`)
- `vcs-backend cwd home gitbutler_managed is_main_worktree` — resolves
  `"but" | "git"`; path arguments remain for compatibility, not
  organization-based routing
- `resolve-stack route backend` — translates a stack route (tool `"stack"`) to
  the active backend, mapping both the tool and the verb; returns tool
  `"unsupported"` (carrying `[verb, backend]`) when there is no equivalent.
  Non-stack routes pass through unchanged.

`mod.nu` verifies Git topology and management evidence, resolves the backend,
and dispatches; an `"unsupported"` route errors with a clear message. Run the
unit tests after any routing change:

```bash
nu nushell/fj/routing.test.nu
```

# Agent Delivery

Use type-only Conventional Commit prefixes such as `fix:`, `feat:`, `refactor:`,
`test:`, and `docs:` according to the change. Do not use `wip(pi):`.

Follow the workspace publication and delivery rules in `GLOBAL_AGENTS.md`.
Direct-to-master delivery requires explicit owner direction or a separately
authorized role workflow; never merge or override branch protection as part of
this default.

# Work Tracking

Use GitHub issues/PRs for current project tracking. Preserve historical tracker
records; changing the current toolchain does not authorize external cleanup.

Name each task for one concrete action or outcome. Keep attribution, recency,
and constraints in its details, not generic title prefixes. Task ordering
follows the rank-field policy in `GLOBAL_AGENTS.md`. Split independent
deliverables into separate tasks and use artifact-level subtasks to show
processing stages and progress.

Keep SPEC/ROADMAP → GitHub issues → local execution tasks as the planning
hierarchy. Notes and memories provide context rather than a competing backlog.

# Current environment

Do not treat retired organization layouts or services as the current
environment. Verify relevant configuration before making operational claims; do
not invent a replacement layout. Documentation changes do not authorize service
changes, filesystem cleanup, or deletion of historical records.
