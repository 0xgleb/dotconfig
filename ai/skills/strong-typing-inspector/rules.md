# Strong typing

1. **If a domain type exists, use it.** A field named `usd_amount: String` in a
   repo that has a `Usd` newtype is a bug magnet — it bypasses the type system's
   guarantee that USD values are validated, formatted, and arithmetic-safe.
2. **Co-occurring primitives of the same shape want a newtype.** When a
   signature has `amount: u64, price: u64, quantity: u64` with no wrappers, the
   compiler cannot prevent a caller from swapping them. A newtype turns a class
   of runtime bugs into compile errors.
3. **Identifiers need domain types.** Stored or application-facing chat, order,
   user and similar IDs need distinct types even when this is the only ID field
   and no wrapper exists yet. Flag a bare string/number or an alias that remains
   interchangeable with the primitive. Reuse an existing type or propose a
   concrete newtype, opaque/branded type or value object appropriate to the
   language.

## Discover existing domain types

Before reviewing, build a quick inventory of domain newtypes already in the
repo. These are the types you'll check the diff against. Use ripgrep:

```bash
rg -n --no-heading -t rust \
  '^\s*pub(?:\(crate\))?\s+struct\s+([A-Z][A-Za-z0-9]*)\s*\(\s*pub(?:\(crate\))?\s+[A-Za-z_:][A-Za-z0-9_:<>, ]*\s*\)' \
  -r '$1' \
  | sort -u
```

Also grep for common domain-type patterns: types named `Usd`, `Shares`,
`Symbol`, `Price`, `Amount`, `Quantity`, `OrderId`, `BlockNumber`, `Address`,
`Hash`, etc. Adapt to the project's domain — read `docs/domain.md` if it exists,
since it is the source of truth for naming conventions.

For non-Rust projects, look for branded types (TypeScript), value objects (other
languages), or any wrapper that distinguishes a domain concept from its
underlying primitive.

No existing wrappers is not a clean result. Inspect identifier boundaries and
internal state anyway; a single `chat_id: String` or `userId: string` can
justify a concrete domain type without a pair of swappable parameters.
Distinguish nominal/branded types from aliases that provide no separation.

## Scan the diff

For each added or modified line in the diff, look for:

### Primitive-where-domain-type-exists

- A field, function parameter, return type, or local binding uses a raw
  primitive (`String`, `u64`, `i64`, `f64`, `&str`, `Decimal`, `BigInt`, etc.)
  whose **name or context** strongly implies a domain type that already exists
  in the inventory.
- Examples (concrete):
  - `usd: String` when `Usd` newtype exists → flag.
  - `symbol: String` when `Symbol` newtype exists → flag.
  - `block: u64` when `BlockNumber` exists → flag.
  - `price_usd: f64` when `Usd` exists → flag.
- Be strict about evidence: the variable's **name** should clearly map to the
  domain type. Don't flag generic `u64` counters or loop indices.

### Missed-newtype opportunity

- A signature or struct introduces **two or more primitives of the same
  underlying type** that represent different domain concepts, and no wrapper
  distinguishes them.
- A single persistent/external identifier is stored or passed through internal
  APIs without a distinct domain type. This does not require a second ID or an
  existing wrapper; do not apply it to arbitrary display text or loop counters.
- Example: `fn place_order(amount: u64, price: u64, quantity: u64)` — the
  compiler will not catch swapped arguments. Recommend introducing newtypes
  (`Amount`, `Price`, `Quantity`) if any are already used elsewhere, or suggest
  introducing them if not.
- For co-occurring-primitive findings, only flag when the swap risk is real. Two
  unrelated `usize` lengths in different contexts is not the same as
  `(price, quantity)` in one call.

### What NOT to flag

- Raw SDK / external-API wire representations (serde, HTTP, FFI), provided they
  are converted at the boundary. This is not an exemption for internal
  configuration, transport state or application signatures that keep passing raw
  identifiers after decoding. Verify malformed-input handling and preserve valid
  wire semantics.
- Test fixtures or example values where the primitive is just data.
- Existing code outside the diff (this is a diff-scoped review).
- Style or naming nits unrelated to typing.
- `String` where the project's docs say `String` is the convention (e.g. a CLI
  argument before parsing).
