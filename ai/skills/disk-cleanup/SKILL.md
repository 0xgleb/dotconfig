---
name: disk-cleanup
description: Perform bounded disk-pressure cleanup (unused Nix store GC, verified Cargo build outputs, agent-owned .tmp artifacts) and .tmp/.worktrees .gitignore preflight checks. Use when the resource-pressure guard triggers, disk pressure is reported, or creating .tmp/.worktrees scratch paths.
---

# Disk Cleanup and Artifact Preflight

## Resource-pressure guard and disk cleanup

- Treat the managed resource-pressure guard as the authoritative automatic
  preflight for expensive builds, test sweeps, and workflows. Do not poll `df`,
  `vm_stat`, or process lists before routine work. If the guard blocks, follow
  its bounded cleanup guidance and preserve the crash reserve; disk pressure is
  a cleanup work order, not merely a notification.
- Standing authorization covers:
  1. Running `nix store gc` for unused store paths without deleting generations.
  2. Removing verified Cargo build output directories under `~/code/` after
     inspecting largest contributors with `dust` or `du`, verifying a Rust
     project manifest and exact Cargo output directory, and checking for
     configured live artifacts. This covers pre-existing Cargo outputs in other
     projects (an active or offline worker is not a cleanup exemption). Remove
     build artifacts only, never source or workspace parents, and never Cargo
     registry/toolchain caches.
- Clean both categories regularly as routine maintenance and under disk
  pressure. Once pressure is resolved, return to the primary task without
  revisiting recently cleaned projects on a stale warning.

## Agent-owned scratch artifacts

- Clean agent-owned artifacts after verification, including newly created Nix
  result symlinks and stale Pi temporary logs.
- Keep a linked worktree's scratch files under that worktree's `.tmp/`, never
  the main checkout's `.tmp/`. Pass the actual task-worktree root as child cwd.
- Record newly created project `.tmp/` files or directories immediately with
  `artifact_provenance` (a recorded directory covers its descendants).
- Before removing any build output, inspect referenced repository configuration
  and preserve cleanup roots containing configured live artifacts consumed by a
  runtime, watcher, supervisor, release, or deployment process unless disruption
  is explicitly requested.

## `.tmp/` and `.worktrees/` `.gitignore` preflight

In a Git checkout, before using `.tmp/` or `.worktrees/`:

1. Record working-tree/index state.
2. Verify directory-wide ignore coverage with `git check-ignore --verbose` on
   both the directory itself and the intended artifact path (a file-specific
   match such as `*.log` is insufficient).
3. If missing, add the directory pattern to that checkout's `.gitignore`,
   preserving existing rules, and recheck both paths. No separate approval is
   needed for these two directory patterns.
4. Account for an owned repair as a separate preflight unit through the
   repository's checkpoint/publication workflow, isolating the ignore hunk from
   pre-existing changes. (During `/handover`, save the repair and include it in
   the handover without publication.)
