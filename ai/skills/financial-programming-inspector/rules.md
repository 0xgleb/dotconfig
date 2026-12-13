# Financial programming

1. **Floating point is not money.** `f64`/`f32`/`number` for an amount, price,
   balance, or fee is a defect unless the value is explicitly display-only or an
   analytics approximation. Money is integers in the smallest unit, a decimal
   type, or a domain type wrapping one of those.
2. **Every rounding is a policy decision.** A division or scaling of a monetary
   value without an explicit rounding mode (floor/ceil/half-even, and in whose
   favor) is an unstated policy that will surprise someone. Directionality
   matters: fees round in whose favor? Payouts truncate or round? The code must
   make the choice legible.
3. **Units and scales are part of the type.** Cents vs dollars, wei vs eth,
   token base units vs display units, 6-decimal USDC vs 18-decimal tokens, basis
   points vs percentages vs fractions — mixing scales is the classic silent
   money bug. A value's scale must be evident at every use site.
4. **Operation ordering decides precision.** `a / b * c` and `a * c / b` differ
   in integer and decimal arithmetic. Multiply-before-divide (or an explicit
   justification) is the rule; sums of many rounded terms drift from the rounded
   sum.
5. **Value is conserved.** Splits must sum to the original (the last share takes
   the remainder), fees plus net must equal gross, double-entry legs must
   balance. Any code that fans a monetary amount out or in must make the
   conservation invariant checkable — ideally checked.
6. **Money movement must be idempotent.** A transfer, payout, or ledger write
   that can be retried without an idempotency key or dedup guard will eventually
   double-move funds.
7. **Accounting identities must close.** Deposits, withdrawals, fees, funding,
   realized returns, unrealized returns, liabilities, and current equity must
   form one explicit identity at one valuation basis. Monetary subledgers and
   projections need cross-ledger reconciliation, not independent formulas that
   merely look plausible.

## Identify monetary surfaces in the diff

Scan added/modified lines for anything that holds or computes with value:

- **Representations:** fields/params/returns named `amount`, `price`, `balance`,
  `fee`, `value`, `cost`, `notional`, `pnl`, `usd`, `payout`, and their types
  (`f64`, `Decimal`, `U256`, `i64`, `BigInt`, `number`).
- **Arithmetic:** `*`, `/`, `%`, `pow(10, …)`, `10^n` literals,
  `checked_*`/`saturating_*`/`wrapping_*` (or their absence), casts and
  narrowing conversions near monetary values.
- **Rounding:** `round`, `floor`, `ceil`, `trunc`, `to_fixed`,
  `Decimal::round_dp`, integer division of amounts.
- **Scaling boundaries:** decimals lookups, base-unit/display conversions,
  fixed-point conversions, percentage/bps math.
- **Movement and persistence:** ledger writes, transfer calls, payout dispatch,
  balance mutations, retry loops around any of these.
- **Accounting and projections:** deposits/withdrawals, realized/unrealized
  returns, fees/funding, liabilities, equity, NAV, protocol exposure, position
  totals, and every conversion or residual used to reconcile them.

For each surface, identify the representation, the scale, the rounding behavior,
and (for movement) the idempotency story.

## What to flag

### Representation

- Floating point holding or computing a monetary value that feeds anything other
  than display/logging — including "just one intermediate" float hops
  (`decimal -> f64 -> decimal`).
- Monetary values in types too narrow for the domain's range (e.g. `u64` for an
  18-decimal token amount), or signed/unsigned mismatches that make negative
  balances representable where they shouldn't be (or vice versa).
- Equality comparison on floats that are somehow already carrying money.

### Rounding and precision

- Division or scaling of money with no explicit rounding mode, or a mode that
  favors the wrong party (e.g. fee computation rounding down in the payer's
  favor when the spec says otherwise — cite the spec if visible).
- Divide-before-multiply on integer/decimal amounts without justification.
- Summing per-item rounded values where the total is also rounded independently
  (drift), or splitting an amount into shares that don't provably sum back to
  the original.
- Double rounding: rounding an already-rounded intermediate.

### Units and scaling

- Two different scales meeting in one expression with no conversion (cents +
  dollars, bps * fraction, 6-dec * 18-dec token math).
- Hardcoded decimal assumptions (`* 1_000_000`, `10u128.pow(18)`) where the
  asset's decimals are dynamic or come from config/chain.
- A conversion applied twice or zero times along some code path.
- Percentages vs basis points vs fractions confused in rate math.

### Overflow and casts

- Unchecked arithmetic (`+`, `*`) on amounts in a language/mode where it wraps
  or panics, when checked/saturating variants (or wider intermediates) are the
  codebase's convention.
- Narrowing casts (`as u64`, `Number(bigint)`, `u128 -> i64`) on values that can
  exceed the target — the u64-vs-u256 class of bug.

### Movement invariants

- Retryable money movement with no idempotency key, dedup, or exactly-once
  guard.
- Ledger/balance updates where the debit and credit can partially apply (no
  transaction boundary visible in the diff and none referenced).
- Fee-plus-net vs gross, or split-sum vs original, computed independently in two
  places that can diverge.

### Accounting identities and cross-ledger reconciliation

- Deposits minus withdrawals plus returns minus fees/funding/liabilities does
  not provably reconcile to current equity on the same units and valuation
  basis.
- Monetary subledgers, position sums, exposure totals, and NAV use inconsistent
  signs, scales, marks, residual treatment, or inclusion rules.
- One monetary projection is recomputed independently instead of deriving from
  or reconciling against the canonical ledger/book.
- Reconciliation tolerances are unspecified, wider than the smallest-unit and
  valuation policy justify, or silently absorb real value drift.

Reconcile monetary units, rounding, signs and residuals across views.

## What NOT to flag

- Display/formatting code converting to float or string at the UI edge.
- Test fixtures using literal numbers as data.
- Analytics/metrics code explicitly outside the money path (charts, approximate
  dashboards) — unless its output feeds decisions that move money.
- Existing code outside the diff (this is a diff-scoped review; `audit`
  synthetic diffs make everything in scope).
