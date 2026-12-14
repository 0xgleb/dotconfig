# Rules by scope

Each inspector's skill file is `<directory>/rules.md`. The directory names below
identify rule sets, not slash commands. Use [inspect](../inspect/SKILL.md) for a
standalone review.

Use the file list **and** behavior, including proposals and unchanged callers.
From the skills directory read only matching `<directory>/rules.md` files.
Before implementation, apply relevant constraints to the smallest viable change.
During review, trace actual failure paths and check explicit conventions.
Examples are diagnostic signals. Project requirements and justified exceptions
take precedence. A preference alone never warrants a rewrite or a new
abstraction.

| Key                    | Rules directory                              | Applies to                                                                                                                                                                                                   |
| ---------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| code-style             | `code-style-inspector`                       | source code in any language                                                                                                                                                                                  |
| test                   | `test-inspector`                             | test files or new/changed retained behavior, even when no test file changed                                                                                                                                  |
| rust                   | `idiomatic-rust-inspector`                   | `.rs` or `Cargo.toml`                                                                                                                                                                                        |
| typescript             | `idiomatic-typescript-inspector`             | `.ts` / `.tsx`                                                                                                                                                                                               |
| effect                 | `idiomatic-effect-inspector`                 | a TS file importing `effect`                                                                                                                                                                                 |
| nushell                | `idiomatic-nushell-inspector`                | `.nu`                                                                                                                                                                                                        |
| nix                    | `idiomatic-nix-inspector`                    | `.nix`                                                                                                                                                                                                       |
| solidjs                | `idiomatic-solidjs-inspector`                | `solid-js` used                                                                                                                                                                                              |
| svelte                 | `idiomatic-svelte-inspector`                 | `.svelte`                                                                                                                                                                                                    |
| github-actions         | `idiomatic-github-actions-inspector`         | files under `.github/workflows/`                                                                                                                                                                             |
| terraform              | `idiomatic-terraform-inspector`              | `.tf`                                                                                                                                                                                                        |
| infra-access           | `infra-access-inspector`                     | changed effective infrastructure access: IAM, network policy, workload or operator identity, SSH, metadata, secrets, Terraform state access, CI/runner privileges, or recovery permissions, in any file type |
| functional-programming | `idiomatic-functional-programming-inspector` | functional transformations, effect boundaries or partial functions (`.rs`/`.ts`/`.tsx`/`.nu`/`.nix`)                                                                                                         |
| strong-typing          | `strong-typing-inspector`                    | domain types, identifiers or values crossing configuration, application or persistence boundaries                                                                                                            |
| external-contract      | `external-contract-inspector`                | external touchpoints (HTTP/RPC/SDK responses, on-chain ABIs, units/decimals)                                                                                                                                 |
| defensive-programming  | `defensive-programming-inspector`            | stateful flows, persistence/recovery, accounting, reconciliation or conservation equations, aggregate/projection derivation, or the same domain state shown through multiple views                           |
| architecture-direction | `architecture-direction-inspector`           | new capabilities, architecture/spec proposals (including docs-only), dependency manifests, ownership/public boundaries, lifecycle, persistence/transport/deployment changes or migrations                    |
| financial-programming  | `financial-programming-inspector`            | monetary values, balances, prices, fees, ledger entries, token math, equity/NAV, cash flows, or monetary projections                                                                                         |
| quantitative-research  | `quantitative-research-inspector`            | strategy/signal research, forecasting, backtests, optimization, portfolio/project/provider allocation, pacing/burn-rate models, or statistical decision rules                                                |
| quantitative-trading   | `quantitative-trading-inspector`             | trading implementation (orders, fills, positions, market data, executable signals, backtests)                                                                                                                |
| risk-management        | `risk-management-inspector`                  | automated money paths, aggregate exposure, position sizing, payment dispatch, leverage/concentration, liquidity/capacity, drawdown, or stress controls                                                       |
