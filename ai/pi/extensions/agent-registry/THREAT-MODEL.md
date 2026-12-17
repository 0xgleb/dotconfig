# Pi agent registry threat model

The registry coordinates local responsibility. It is not an authorization layer,
a process sandbox, or a source of production credentials.

## Trust boundaries

1. **Model -> `agent_registry` tool:** validate role, project, pagination and
   explicit administrative confirmation before accessing or changing ownership.
2. **Process -> shared SQLite database:** every row may be stale, malformed,
   maliciously edited, or concurrently targeted by another Pi process.
3. **Wall clock and process liveness -> lease logic:** clocks can move and
   processes can die between heartbeat and mutation.
4. **Registry role -> project tools:** role names and advertised capabilities
   are descriptive data and must never add tools or authorize an action.
5. **Registry -> Pi UI/model context:** treat paths, labels and diagnostics as
   untrusted data. Bound displayed rows and keep exact selection separate from
   previews.
6. **Pi -> Zellij (future explicit spawning):** tab/pane IDs and focus state are
   untrusted external responses; background focus restoration must be verified.
7. **Storage adapter boundary:** the SQLite adapter is first; a future
   event-sorcery TypeScript adapter must satisfy the identical contract without
   changing tool semantics.

## Assets

- exclusive ownership of each `{project, role}` pair;
- continuity of the explicitly preserved project during administrative cleanup;
- separation between responsibility routing and operational authority;
- the user's active Zellij tab, pane, and prompt draft;
- project paths and bounded safe diagnostics;
- denial of all credential, wallet, signer, unrestricted database, and raw SSH
  access not independently exposed by project-specific tools.

## STRIDE controls

| Threat                 | Concrete abuse case                                                              | Control and first failing test                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Spoofing               | A stale session changes a replacement lease.                                     | Mutations bind owner and lease IDs.                                                                                      |
| Tampering              | Two processes race a role claim or a writer dies mid-transition                  | SQLite `BEGIN IMMEDIATE` transaction; concurrent-claim and killed-writer tests                                           |
| Repudiation            | Ownership cannot be attributed.                                                  | Lease records identify the owner and heartbeat.                                                                          |
| Information disclosure | Untrusted labels alter displayed rows.                                           | Bound and normalize previews.                                                                                            |
| Denial of service      | A large roster overwhelms a model turn.                                          | Filter and paginate discovery results.                                                                                   |
| Elevation of privilege | Claiming `privileged-role` grants shell, wallet, signer, SSH, or database rights | Registry never changes active tools; policy revision is descriptive and tool-level allow/deny tests remain authoritative |

## Security invariants

- Exactly one unexpired lease may exist per canonical project-role key.
- A lease is valid only for its owner, lease ID, policy digest, and TTL.
- Model identity never affects authority.
- Creating a role lease requires an explicit claim.
- Operational leases have no automatic completed state.
- Schema upgrades preserve historical data. Only agents and leases participate
  in discovery and ownership.
- Manual interruption pauses work without silently releasing ownership.
- Unknown schema versions and malformed rows fail closed. Corrupt state is never
  replaced with an empty registry, because that would erase ownership and permit
  split-brain.
- Every string persisted from model input is length-bounded, control-character
  free, and rejects credential-shaped paths. Role names use a closed syntax.
- The state root is fixed by the extension from XDG/home state directories; tool
  input cannot choose an arbitrary filesystem path.
- No registry record contains credentials, secret values, wallet data, financial
  amounts, raw subprocess output, or unrestricted remote connection details.
- Unknown storage/process errors become bounded typed diagnostics; raw SQLite,
  filesystem, row, and model-supplied error text never reaches UI or model
  output.

## Observability questions

- **Who owns a role and is it live?** One typed registry snapshot/widget.
- **Why is a lease unusable?** One typed lease status/reason.
- **Was background focus restored?** One typed launch outcome when spawning is
  implemented; no prose-only success claim.

## Dependency and future-adapter posture

No new dependency is introduced: Effect is already installed for Pi extensions.
The SQLite store implements an Effect `RegistryStore` service using Node 24's
built-in `node:sqlite`, so no package is added. Event-sorcery 0.5.0 TypeScript
bindings may later provide another adapter, but unreleased APIs are not assumed
and no local event-sorcery imitation is built.
