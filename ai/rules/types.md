# Strong typing

1. **If a domain type exists, use it.** A field named `usd_amount: String` in a
   repo that has a `Usd` newtype is a bug magnet -- it bypasses the type
   system's guarantee that USD values are validated, formatted, and
   arithmetic-safe.
2. **Co-occurring primitives of the same shape want a newtype.** When a
   signature has `amount: u64, price: u64, quantity: u64` with no wrappers, the
   compiler cannot prevent a caller from swapping them. A newtype turns a class
   of runtime bugs into compile errors.
3. **Identifiers need domain types.** Stored or application-facing chat, order,
   user and similar IDs need distinct types even when this is the only ID field
   and no wrapper exists yet. Do not leave them as bare strings/numbers or
   interchangeable aliases. Reuse an existing type or introduce a concrete
   newtype, opaque/branded type or value object appropriate to the language.

## Existing domain types

Check the repository for existing domain newtypes, branded types (TypeScript),
value objects, or `docs/domain.md` before introducing or accepting primitive
representations (for example `Usd`, `Shares`, `Symbol`, `Price`, `Amount`,
`Quantity`, `OrderId`, `BlockNumber`, `Address`, `Hash`).

Absence of existing wrappers does not waive identifier typing. A single
`chat_id: String` or `userId: string` crossing configuration, persistence, or
internal API boundaries still calls for a concrete domain type rather than an
interchangeable alias.

## Rules

### Reuse existing domain types

- Do not use a raw primitive (`String`, `u64`, `i64`, `f64`, `&str`, `Decimal`,
  `BigInt`, etc.) for a field, parameter, return type, or binding whose name or
  context maps to an existing domain type (for example `usd: String` when `Usd`
  exists, `symbol: String` when `Symbol` exists, `block: u64` when `BlockNumber`
  exists, `price_usd: f64` when `Usd` exists).
- Apply this only when the value clearly maps to a domain concept, not to
  generic `u64` counters or loop indices.

### Introduce newtypes for swappable primitives and identifiers

- Wrap two or more primitives of the same underlying type representing distinct
  domain concepts in the same signature or struct when callers can swap them
  (for example `amount: u64, price: u64, quantity: u64` -> `Amount`, `Price`,
  `Quantity`). Require real swap risk rather than wrapping unrelated `usize`
  lengths in separate contexts.
- Give persistent or external identifiers stored or passed through internal APIs
  a distinct domain type, even without a second ID or existing wrapper. Do not
  apply this to arbitrary display text or loop counters.

### Exceptions

- Raw SDK / external-API wire representations (serde, HTTP, FFI), provided they
  are converted at the boundary. Internal configuration, transport state, and
  application signatures must not keep passing raw identifiers after decoding.
  Verify malformed-input handling and preserve valid wire semantics.
- Test fixtures or example values where the primitive is just data.
- `String` where the project's docs establish `String` as the convention (e.g. a
  CLI argument before parsing).

## Data Clique conventions

- Parse input into domain types at the boundary. Model finite sets and mutually
  exclusive states with variants carrying only the applicable data. Replace
  ambiguous boolean arguments with named operations or variants. Use smart
  constructors for invariants and typestate for protocol transitions.
