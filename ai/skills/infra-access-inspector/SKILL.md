---
name: infra-access-inspector
description: Review effective infrastructure access across IAM, networking, host and workload identity, SSH, metadata, secrets, Terraform state, CI runners, and backups. Run when a change adds, removes, or alters a principal's ability to reach, read, mutate, administer, or recover infrastructure, regardless of file type.
user-invocable: true
allowed-tools:
  - Read
  - Grep
  - Glob
  - "Bash(git diff *)"
  - "Bash(git merge-base *)"
  - "Bash(git show *)"
  - "Bash(gh pr diff *)"
argument-hint: "[pr-number | pr-url]"
---

Review who can do what after the change, and which required access would stop
working. Use the effective policy across layers, not the apparent intent of an
individual resource. Threat-model-first owns pre-code threat design; this lane
checks the proposed or implemented access path against its contract.

## Scope and evidence

Use the engine's diff as supplied. In an audit, treat all-additions diffs as
standing code. In a standalone review, use the requested PR diff or compare the
current branch against its merge base. Read changed resources and the related
Terraform root, NixOS host and systemd configuration, CI workflow and runner
profile, or policy and recovery runbook at the same revision. Do not infer a
PR's policy from a different checked-out version. Read declarations only for
credentials: do not open live state, raw plan JSON, secret files, private keys,
or real variable inputs. Do not authenticate to a provider, deploy, change
access, test against production endpoints, or call a metadata service.

For each changed access boundary, identify the allowed and denied principals,
exact required operations, target resource, and source of that requirement.
Follow **principal → credential → effective grant or route → operation on
resource**. Check both newly reachable operations and required access that is
removed. Cover applicable paths only:

- **Cloud authorization:** resource and inherited roles, conditions, group
  membership if evidenced, impersonation and delegation, default or shared
  identities, metadata credential exposure to services, and who can change the
  grant itself. Resource privacy is not evidence that inherited IAM denies it.
- **Network and host:** firewall rules, target selectors, public/private routes
  and bind addresses, SSH principals and metadata keys, service users, and
  privileges inherited through the host. Separate reachability from
  authentication and authorization.
- **CI and secrets:** job source and trust, runner identity and isolation,
  persistent credentials or caches, which process can read which secret, and
  value exposure through generated images, the Nix store, state, plan artifacts
  and logs. Display redaction is not proof of exclusion from stored artifacts.
- **Recovery and state:** distinct read/write/delete/restore/admin rights for
  backups and state, prod/dev separation, and whether an independent operator
  can regain access if the deploy identity, runner or host is lost. Do not
  presume backup writers must lack delete access if retention requires it; check
  who owns pruning and which object set that identity can touch.

Prefer effective, authorized and sanitized evidence if supplied. Distinguish
source-inferred behavior, evaluated configuration, mocked results and live
evidence. A private bucket or a synthetic allow/deny assertion is not proof of
effective denial. Missing evidence is not a confirmed vulnerability: name the
specific unresolved policy or test and what decision it blocks. If a required
path cannot be assessed, return partial findings and name the missing evidence
in the engine's `reviewer_error`; don't report the boundary clean. A documented
exception with a matching boundary is not itself a defect.

## Calibration

Suppose recovery policy restricts object access to a prod backup identity and
requires dev CI to be denied. A private versioned GCS bucket can still be
readable by the dev runner if its service account receives a bucket-level
`roles/storage.objectViewer` grant. Trace the runner's identity to the grant and
object-read operation, and point at the grant even when network policy correctly
denies dev SSH to prod. The clean counterpart has no relevant dev grant,
delegation or inheritance, and supplies evidence for that scope. The absence of
a direct member alone is insufficient. A separately authorized read-only
recovery operator is not a finding just for having object read access.

## Findings

In engine mode, use its findings schema and `security` category. Standalone,
return the same substantive fields in prose. For every finding, identify the
file and resource, the changed access path, exact allowed or blocked operation,
impact, evidence level, smallest safe correction, and a concrete verification
step. Suggest a scoped policy check or a disposable allow/deny test with
synthetic identities and objects, not a destructive live experiment. Report
critical only for an evidenced path to unauthorized production control or
sensitive data disclosure/destruction; report high for a consequential isolation
failure or loss of required operational access. Leave pure HCL/Nix idioms and
general replacement/boot mechanics to their respective lanes.
