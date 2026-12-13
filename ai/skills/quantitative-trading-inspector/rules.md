# Quantitative trading

1. **The future is not available.** A signal, feature, or backtest decision may
   only use information with a timestamp strictly before the decision time.
   Look-ahead bias — using the close of the current bar, filling at a price
   observed after the signal, normalizing with full-sample statistics — makes
   results fictional while looking spectacular.
2. **Orders are a state machine, not a call.** New, acknowledged, partially
   filled, filled, cancel-pending, canceled, rejected, expired — code that
   models an order as a boolean or assumes ack means fill will desync its
   position from reality. Every transition the venue can emit must be handled,
   including the out-of-order and duplicate ones.
3. **Execution is not free.** Fills happen at the touch or worse, minus fees; a
   backtest or expected-value calculation that fills at mid, ignores
   fees/slippage, or assumes infinite liquidity at top-of-book overstates every
   edge.
4. **Market data lies about "now".** Quotes go stale, feeds disconnect and
   replay, events arrive out of order, timestamps come in exchange time vs local
   time vs UTC. Any decision on a price must have a story for how old that price
   is allowed to be.
5. **Sides and signs are where PnL bugs live.** Buy/sell, bid/ask, long/short,
   maker/taker, base/quote — every convention flip is a chance to negate PnL or
   double a position. Position math (`signed qty`, `avg entry price` updates on
   partial fills, realized vs unrealized) must be exact.
6. **The venue has rules.** Tick size, lot size, min notional, price bands,
   self-trade prevention — an order computed without snapping to the venue's
   constraints is a rejection (best case) or an unintended price (worst).
7. **A strategy premise must be pinned before code operationalizes it.** Trace
   the implemented decision rule to a named hypothesis, information set, and
   expected execution behavior. Apply quantitative-research rules to the
   evidence for that premise.

## Identify trading surfaces in the diff

Scan added/modified lines for trading logic:

- **Signals & backtests:** feature computation, rolling windows, normalization,
  train/test splits, bar/candle indexing, `shift`/`lag` (or their absence),
  strategy entry/exit conditions, and the boundary between a research premise
  and its executable decision rule.
- **Order lifecycle:** order placement, status/state fields and enums,
  fill/execution handlers, cancel/replace flows, websocket event handlers,
  reconciliation against venue state.
- **Execution modeling:** fill price selection (mid/touch/vwap), fee and
  slippage terms, quantity available at a level, latency assumptions.
- **Market data:** quote/trade/book ingestion, timestamp fields and conversions,
  staleness checks, sequence numbers, snapshot+delta handling.
- **Positions & PnL:** position updates, average-price math, realized and
  unrealized PnL, inventory sign conventions, base/quote directions.
- **Venue constraints:** tick/lot/min-notional handling, price/qty snapping,
  symbol metadata.

## What to flag

### Look-ahead and leakage

- A decision at time T reading data stamped at or after T: current-bar close
  used for a signal that trades that bar, fills simulated at the signal bar's
  close instead of the next available price, features built with `rolling(...)`
  misaligned so the window includes the current row.
- Full-sample statistics leaking into the past: normalizing/z-scoring with the
  whole series, fitting on all data then backtesting over it, labels built from
  future returns joined without lag.
- Survivorship: universe selection using today's listing/index membership
  applied historically.

### Order lifecycle

- Order state modeled as a bool/option where the venue has a richer lifecycle;
  ack conflated with fill; partial fills dropped, treated as complete, or
  double-counted when the final fill arrives.
- Missing handling for reject, expire, cancel-race (cancel confirmed after a
  fill), duplicate or out-of-order execution reports (no sequence/dedup).
- Position updated on order _submission_ rather than on execution reports.
- Cancel/replace that can leave both the old and new order live.

### Execution modeling

- Backtest or EV math filling at mid or last with zero fees/slippage, or taking
  full displayed size, when the strategy's edge is smaller than realistic costs
  — the finding is the _unmodeled_ cost, not the parameter.
- Market orders where the logic assumes a known fill price; limit orders where
  the logic assumes immediate fill.

### Market data handling

- Price used with no staleness bound where a decision moves an order or reprices
  a quote.
- Timestamp arithmetic mixing timezones/epoch units (ms vs s vs ns), exchange
  time treated as local, bar boundaries drawn in the wrong zone.
- Snapshot/delta book maintenance without sequence-gap detection or resubscribe
  logic.

### Positions and PnL

- Sign/side errors: bid used where ask belongs, buy adds to a short without
  crossing zero handling, PnL formula that negates for shorts — check every
  formula's directionality on both sides.
- Average entry price not recomputed correctly across partial fills or position
  flips; realized PnL taken from mark instead of fill price.
- Base/quote or contract-multiplier confusion in notional and PnL.

### Venue constraints

- Prices/quantities sent unsnapped to tick/lot size, min-notional unchecked, or
  snapping done with the wrong rounding direction for the side (a buy limit
  rounded _up_ through the ask).

## What NOT to flag

- Deliberate simplifications clearly labeled as such (a prototype backtest with
  a `# no costs modeled` comment) — unless wired into live decisions.
- Existing code outside the diff (audit synthetic diffs put everything in
  scope).
