# Rust

## Rules

| Signal                                                           | Example                                                                                            | Approach                                                                                                                            |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Unnecessary `.clone()`                                           | Cloning where a reference suffices                                                                 | pass by reference                                                                                                                   |
| `Arc<Mutex<_>>` without contention                               | Single-threaded or single-owner context                                                            | use `Rc<RefCell<_>>` or owned value                                                                                                 |
| Manual loop where iterator works                                 | `for i in 0..v.len() { v[i] }`                                                                     | use `iter()`, `enumerate()`, etc.                                                                                                   |
| Match-and-rewrap Option/Result                                   | `match opt { Some(x) => Some(f(x)), None => None }`                                                | use `.map(f)`                                                                                                                       |
| `unwrap()` in non-test code                                      | `file.read().unwrap()` in library                                                                  | propagate with `?`                                                                                                                  |
| Context-free source rewrapping or unjustifiably discarded causes | `.map_err(Error::Source)` or `.map_err(\|_\| Error::Decode)` without required context/sanitization | use typed `#[from]` and `?`; first check the contextual-conversion exceptions below                                                 |
| Duplicated common dependency versions                            | Member repeats a version already shared by workspace members                                       | declare the shared version under `[workspace.dependencies]` and inherit `workspace = true`; preserve local features and optionality |
| Boolean parameters                                               | `fn send(msg, compressed: bool, encrypted: bool)`                                                  | use enums                                                                                                                           |
| Stringly-typed API                                               | `fn set_mode(mode: &str)`                                                                          | use an enum                                                                                                                         |
| Wildcard `_` on owned enum                                       | `match event { A => ..., _ => {} }`                                                                | enumerate variants                                                                                                                  |
| `Box<dyn Error>` in library                                      | Public API returning boxed errors                                                                  | custom error type                                                                                                                   |
| `to_string()` / `format!()` for error                            | Building error messages as strings                                                                 | structured error variant                                                                                                            |
| `.collect::<Vec<_>>()` then iterate                              | Collecting just to iterate again                                                                   | chain iterators                                                                                                                     |
| Redundant `return`                                               | `return value;` at end of function                                                                 | **STYLE** -- just `value`                                                                                                           |
| `if let` ignoring else case on Result                            | `if let Ok(x) = fallible()` silently drops errors                                                  | handle Err                                                                                                                          |
| `unsafe` without SAFETY comment                                  | `unsafe { ptr.read() }`                                                                            | document invariant                                                                                                                  |
| `impl ToString` instead of `Display`                             | Custom `ToString` impl                                                                             | implement `Display`                                                                                                                 |
| `&String` or `&Vec<T>` in parameters                             | `fn foo(s: &String)`                                                                               | use `&str` / `&[T]`                                                                                                                 |
| Nested `Option<Option<T>>`                                       | Confusing nested optionality                                                                       | flatten or redesign                                                                                                                 |

## Useful patterns

- Builder pattern for complex construction
- Newtype wrappers for domain concepts
- `From`/`Into` impls for conversions
- Exhaustive match on enums
- `?` operator for error propagation
- Iterator chains for data transformation
- Type-state pattern for compile-time guarantees
- `Cow<'_, str>` where ownership varies
- `#[must_use]` on fallible or important returns
- Proper `Display` + `Error` implementations

## Visibility and the crate interface

Only the deliberately supported core crate interface should be public. Default
implementation modules, types, fields, constructors and helpers to private;
choose `pub(super)` or `pub(crate)` only for actual internal consumers, and use
the narrowest viable visibility.

Trace the module tree, re-exports, public signatures and consumers before
judging visibility. Types required by the supported interface are part of that
interface. An intentional library API does not need an in-repository caller, but
hypothetical future use is not evidence that an implementation detail belongs in
it. Distinguish declared from effective visibility: a `pub` item in a private
module is not necessarily externally reachable.

Avoid unnecessary public reachability and overly broad internal visibility,
including exports added only for test convenience or to silence dead-code
warnings. Never fix a warning by widening visibility or suppressing the lint.
Use the narrowest visibility supported by actual consumers, preserving the
intentional crate contract and leaving genuinely unused implementation code
visible to Cargo's dead-code diagnostics. Base visibility changes on the
affected surface and consumer evidence rather than mechanically removing every
`pub`.

## Import scope

Import enum variants locally when they make match arms, destructuring or
repeated enum references easier to read. When patterns in a `match` or
`matches!` repeat an enum qualifier, put `use Enum::{...};` in its smallest
enclosing local block; the first lines of a loop body are an appropriate scope.
Import the variants used by that match, even when that includes all variants of
the enum. Keep unrelated isolated constructions and error returns qualified,
such as `SignedArtifactError::HashMismatch`, rather than hoisting every variant
used anywhere in a function. Retain qualification when it clarifies the
variant's origin or resolves a name collision. Use initializer-local imports in
`const` or `static` initializers.

Keep all other imports at module/file scope, including types, traits and
functions; test-module imports remain at that module's scope. General
qualification and use-site readability belong to `style.md`.

## Error conversions and workspace dependencies

Use typed source errors and `thiserror` `#[from]` variants with `?` for ordinary
fallible conversions. Do not discard a decoder error into an operation-specific
unit variant or replace a simple conversion with a manual `map_err` closure.
Name source variants for the source error, not an arbitrary operation.

Verify exceptions rather than rewriting mechanically: adding a file path,
redacting a token-bearing URL, or adapting a generic serialization boundary may
require a contextual conversion or custom `From`. Preserve those guarantees;
never remove context, expose secrets, fabricate another crate's error, use
`.ok()` to lose failure, or hide the same mapping in a gratuitous helper. Cover
malformed input and preserved source chains with realistic regressions.

For Cargo changes, inspect root and member manifests even if no `.rs` file
changed. Common dependencies belong in `[workspace.dependencies]`; members
inherit them with `workspace = true`. Keep member-specific features,
`default-features` and `optional` behavior intact. Do not unify genuinely
different version requirements or alter lockfile pins merely to remove a local
version declaration.

General spacing, qualification and cross-language identifier discipline are
covered by `style.md` and `types.md`; their required conventions are not
optional just because they are easy to fix.

## Data Clique conventions

- Use newtypes for identifiers, quantities and units. Convert to SDK primitives
  at the adapter. Prefer named destructuring over `.0`. Match owned enums
  exhaustively so adding a variant forces a decision. Use `let-else` and `?`.

- Implement arithmetic on domain newtypes with `std::ops` traits (`Add`, `Sub`,
  `Mul`, `Div`, etc.). Set `Output = Result<DomainValue, ArithmeticError>` and
  use checked operations inside the implementation. For example,
  `impl Mul<UnitPrice> for Quantity` returns
  `Result<Notional, ArithmeticError>`; callers write
  `let notional = (quantity * price)?;`. Implement only meaningful operand
  combinations. Adding a price to a quantity should not compile.

- Keep primitive arithmetic inside the newtype implementation. Do not unwrap
  amounts to calculate in business logic, expose unchecked operators alongside
  checked methods, or substitute free functions or named arithmetic methods for
  operators. Distinguish overflow, division by zero and forbidden precision loss
  in typed errors where applicable. Make permitted rounding an explicit domain
  decision. Test result units, failure cases and precision boundaries.

- Return `Result` with `thiserror` enums. Preserve source errors with `#[from]`
  or `#[source]`; name conversion variants after the source type. Use `map_err`
  for additional context or conversions that cannot use `From`. Do not flatten
  errors into strings or fabricate another crate's errors.

- No production `unwrap`, `expect`, `panic!`, `unimplemented!`, panicking
  indexing or unchecked arithmetic that can overflow. Use `get` and checked
  operations. Remove `todo!` stubs before delivery.

- Use `unreachable!` in production only when both conditions hold:
  1. A `proptest` checks that the branch is unreachable across the full input
     domain of the relevant type.
  2. The type's smart constructor enforces the invariant that makes the branch
     unreachable. Every parser uses that constructor, and no construction path
     can bypass the invariant.

- Default to private. Widen to `pub(super)`, `pub(crate)` or `pub` only for a
  real consumer. Do not export internals for tests or to hide dead code. Use
  `//!` for modules and `///` for public APIs and fields, including restricted
  visibility. Keep macros limited to mechanical repetition.

- Group external imports before internal imports with a blank line between
  groups. Import tracing macros unqualified. Keep imports at module scope except
  for enum variants.

- When `match` or `matches!` patterns repeat an enum qualifier, import every
  variant of that enum used in the patterns, even those used only once. Use the
  smallest enclosing block, including the initializer for a `const` or `static`.
  The exception is a name collision or ambiguous origin: keep that variant
  qualified. Leave unrelated isolated errors qualified.

- Use compile-time macros for hardcoded values when available, such as `dec!`
  for `Decimal`. Reserve runtime parsing for dynamic input at system boundaries.

- Expose a crate's capability trait by default. Gate real and mock
  implementations behind Cargo features and make their heavy dependencies
  optional. Write business logic against the trait. For tests, add the crate
  itself as a dev-dependency with the required implementation features enabled.

- Use `backon` by default for retries and backoff. Prefer its retry predicates,
  delay adjustments and notification hooks to handwritten counters, sleep loops
  or exponential-delay calculations. Use custom retry logic only when a concrete
  requirement makes `backon` unsuitable. Document that requirement alongside the
  implementation.

- Prefer `cargo add <crate>` when useful. Manual manifest edits are fine with
  verified versions. Preserve each crate's features and optional dependencies
  when moving dependencies to workspace inheritance.

- Generate SQLx migrations with `sqlx migrate add <name>` in the owning project.
  Never create migration files manually.

- Use `cargo check` for compilation, the project's test runner for behavior, and
  Clippy and rustfmt for final verification. Never use `cargo build` for
  verification. Build only when you need the binary.
