# Defensive programming

1. **The system has invariants, not just validated fields.** Derive them from
   ADRs, specs, domain types, persistence, state transitions, and user-visible
   projections.
2. **Every balance sheet has an equation.** Deposits minus withdrawals plus
   realized and unrealized returns minus fees must reconcile to current equity
   on one valuation basis.
3. **Every projection must reconcile to one canonical book.** Whole-book
   protocol exposure, the sum of all positions, and NAV/performance must agree
   after explicit scope, unit, timestamp, and valuation adjustments.
4. **Temporal invariants matter.** A correct value at T1 cannot be reconciled
   with another value at T2 without an explicit bridge.
5. **Validate before mutation and fail closed.** An invariant violation returns
   a specific typed/domain error. It never panics, clamps, truncates, invents a
   default, or continues with partial state.
6. **Test the system identity.** Every invariant needs a valid path, a malformed
   or boundary path, and -- when represented in several places -- a cross-view
   reconciliation test.

## System invariants

For each stateful path, make explicit:

- the canonical source or sources of truth;
- state transitions and cash, value, inventory, or exposure flows;
- derived aggregates and user-visible projections;
- units, scope, valuation timestamp, fee and return convention;
- the reconciliation equation and any explicitly permitted residual;
- the typed failure and operator signal when reconciliation breaks.

Trace each value end to end:

`input -> validated domain state -> mutation -> persisted state -> aggregation -> API/UI projection -> recovery/replay`

Avoid redundant checks when a type, validated constructor, transaction, or
canonical derivation already enforces the invariant across every entry path.

## Defects to avoid

- Individually valid components that cannot reconcile globally.
- Duplicate formulas or independently maintained aggregates that can drift.
- Partial-book totals presented as whole-book values.
- NAV, equity, exposure, balance, or performance views using different scope,
  units, marks, liabilities, valuation basis, or timestamps without an explicit
  bridge.
- Accounting identities that omit fees, funding, realized or unrealized returns,
  pending transfers, liabilities, or reserved/held state.
- Validation after durable or externally visible mutation.
- Recovery, replay, migration, or deserialization paths that reconstruct a state
  forbidden by the live constructor.
- Panic, assertion, non-null assertion, partial indexing, silent fallback,
  coercion, clamping, unchecked arithmetic, or unbounded work on
  boundary-controlled state.
- An invariant added without malformed, boundary, transition, and cross-view
  regression tests.

## Data Clique conventions

- Treat configuration, persisted state and external responses as fallible.
  Return specific typed errors for missing required fields, invalid ranges,
  precision loss, overflow and broken invariants. Never silently clamp, coerce,
  invent defaults or continue with partially trusted state. Get explicit
  approval before adding defaults such as `#[serde(default)]` or `unwrap_or`.
  Keep monetary quantities exact and distinguish units in the type system.

- Log structured runtime values once at the operation that owns the outcome.
  Prefer completion records. Use error for actionable failures, warn for
  unexpected recovery, info for lifecycle, debug for operations and trace for
  fine detail. Verify required log fields and levels alongside behavior.

## Error management

- **Never collapse unrelated failure classes.** Keep domain/policy rejections,
  infrastructure/transport failures, timeouts/cancellations, malformed inputs,
  and missing evidence as distinct typed variants or structured error codes
  across every boundary. Two failures with different causes or remedies must not
  share one opaque error.
- **Preserve causal chains across boundaries.** Carry the underlying cause,
  origin/source, and correlation identifiers across process, RPC, and adapter
  boundaries. Never replace an upstream error with a generic catch-all message,
  and never drop an earlier failure or denial reason when a subsequent error
  occurs.
- **Keep attribution honest.** Never attribute an automated, policy, or
  infrastructure decision to a human operator (or vice versa), and never report
  missing evidence as a confirmed cause.
- **Make diagnostics actionable.** Surface the failing boundary, operation, and
  verbatim underlying reason (redacting secrets only) so callers and operators
  can diagnose the root cause without guessing.
