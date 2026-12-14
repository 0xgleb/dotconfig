# Rules by scope

Each key below maps to `ai/rules/<key>.md`. Use
[inspect](../skills/inspect/SKILL.md) for a standalone read-only review.

Select rules from both the changed files and the affected behavior (including
proposals and unchanged callers). Apply matching rules to the smallest viable
change; project requirements and justified exceptions take precedence over
general guidance. A preference alone never warrants a rewrite or a new
abstraction.

| Key                    | Applies to                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| code-style             | source code in any language                                                                                                                                                                                  |
| test                   | test files or new/changed retained behavior, even when no test file changed                                                                                                                                  |
| rust                   | `.rs` or `Cargo.toml`                                                                                                                                                                                        |
| typescript             | `.ts` / `.tsx`                                                                                                                                                                                               |
| effect                 | a TS file importing `effect`                                                                                                                                                                                 |
| nushell                | `.nu`                                                                                                                                                                                                        |
| nix                    | `.nix`                                                                                                                                                                                                       |
| solidjs                | `solid-js` used                                                                                                                                                                                              |
| svelte                 | `.svelte`                                                                                                                                                                                                    |
| github-actions         | files under `.github/workflows/`                                                                                                                                                                             |
| terraform              | `.tf`                                                                                                                                                                                                        |
| infra-access           | changed effective infrastructure access: IAM, network policy, workload or operator identity, SSH, metadata, secrets, Terraform state access, CI/runner privileges, or recovery permissions, in any file type |
| functional-programming | functional transformations, effect boundaries or partial functions (`.rs`/`.ts`/`.tsx`/`.nu`/`.nix`)                                                                                                         |
| strong-typing          | domain types, identifiers or values crossing configuration, application or persistence boundaries                                                                                                            |
| external-contract      | external touchpoints (HTTP/RPC/SDK responses, on-chain ABIs, units/decimals)                                                                                                                                 |
| defensive-programming  | stateful flows, persistence/recovery, accounting, reconciliation or conservation equations, aggregate/projection derivation, or the same domain state shown through multiple views                           |
| architecture-direction | new capabilities, architecture/spec proposals (including docs-only), dependency manifests, ownership/public boundaries, lifecycle, persistence/transport/deployment changes or migrations                    |
| financial-programming  | monetary values, balances, prices, fees, ledger entries, token math, equity/NAV, cash flows, or monetary projections                                                                                         |
| quantitative-research  | strategy/signal research, forecasting, backtests, optimization, portfolio/project/provider allocation, pacing/burn-rate models, or statistical decision rules                                                |
| quantitative-trading   | trading implementation (orders, fills, positions, market data, executable signals, backtests)                                                                                                                |
| risk-management        | automated money paths, aggregate exposure, position sizing, payment dispatch, leverage/concentration, liquidity/capacity, drawdown, or stress controls                                                       |
