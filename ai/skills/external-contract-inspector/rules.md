# External contract

1. **Every external boundary is a guess until proven otherwise.** Wire types,
   numeric widths, units/decimals, field names, nullability, enum variants,
   error response shapes, pagination, ordering, status codes, timestamp formats,
   address/hash encodings — all of it is an assumption unless backed by a doc
   reference or a real-response test.
2. **"It deserializes" is not proof.** A struct with `#[derive(Deserialize)]`
   only proves the code can parse _the author's mental model_ of the response.
   If the test fixture was hand-written to match that model, it proves nothing
   about the real API. The fixture must come from (or be checked against) an
   actual recorded response.
3. **Blast radius sets severity.** A wrong assumption about a numeric width,
   unit, or decimal scaling at a **money or on-chain boundary** can silently
   corrupt balances or lose funds — that is critical/high. A wrong assumption
   about a cosmetic field is low.

## Identify external touchpoints in the diff

Scan added/modified lines for any place that reads from or writes to an external
contract. Signals to grep for and reason about:

- **HTTP / REST / GraphQL:** `reqwest`, `fetch`, `http`, `client.get/post`, URL
  literals, `serde_json::from_*`, `.json()`, response structs derived with
  `Deserialize`.
- **On-chain / blockchain:** ABI definitions, `abigen!`, contract bindings,
  `decode`/`encode`, `U256`/`u256`/`u64`/`u128` near token amounts, event log
  parsing, calldata construction, CCTP / bridge / cross-program message structs.
- **RPC / SDK:** vendor SDK calls whose return types the code destructures,
  gRPC/protobuf messages, websocket frames.
- **Units & scaling:** decimals, `* 10^n`, `pow(10, …)`, basis points,
  wei/gwei/lamports, cents-vs-dollars conversions at a boundary.
- **Config / env from an external producer:** formats of values the code did not
  itself write.

For each touchpoint, identify the **specific assumption** the code makes: the
exact type/width, unit, field name, nullability, or shape it relies on.

## Check whether each assumption is pinned to reality

For every touchpoint, look for **at least one** of:

- **(a) A cited authoritative reference.** A code comment, doc, or PR
  description that points to the API docs / OpenAPI spec / ABI / protocol spec
  and matches the assumed shape. The citation must be specific enough to verify
  (a versioned doc link, an ABI file in the repo, a schema), not "per the API."
- **(b) A test encoding a real response.** A test whose fixture is a real or
  recorded response from the actual system (a captured payload, a golden file, a
  recorded VCR/cassette, an integration test that hits the real
  endpoint/contract) — not a hand-constructed value that merely re-states the
  author's assumption.

If neither exists, the assumption is **unverified** — flag it.

Read the relevant test files and source to make this determination; do not
guess. If a test fixture exists, check whether it looks captured (realistic,
full, possibly with a provenance comment) versus synthesized to match the code.

## What NOT to flag

- Internal contracts between modules.
- Touchpoints already backed by a cited spec **or** a real-response test —
  that's exactly what we want; do not nag for both.
- Pure refactors that move existing external-boundary code without changing the
  assumed shape (no new assumption introduced).
- Existing code outside the diff (this is a diff-scoped review).
- Generated bindings (e.g. `abigen!` output, protobuf-generated code) whose
  types come directly from the authoritative artifact — the artifact _is_ the
  citation. But do flag hand-written code that _reinterprets_ those types (e.g.
  casting a generated `U256` down to `u64`).
