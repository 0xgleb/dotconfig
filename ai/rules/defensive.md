# Defensive programming

## Error management

For error classification, causal preservation, and diagnostics across
boundaries, apply Data Clique's
[Error management](~/code/dataclique/rules/defensive.md#error-management) rule.
Read that section in `~/code/dataclique/rules/defensive.md` or the configured
Data Clique checkout. If absent, report the missing rule before treating the
design or review as complete.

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
