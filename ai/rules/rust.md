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
| Redundant `return`                                               | `return value;` at end of function                                                                 | **STYLE** — just `value`                                                                                                            |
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
repeated enum references easier to read. For a match that repeats the enum
qualifier, put `use Enum::{...};` in its smallest enclosing local block; the
first lines of a loop body are an appropriate scope. Import the variants used by
that match, even when that includes all variants of the enum. Keep unrelated
isolated constructions and error returns qualified, such as
`SignedArtifactError::HashMismatch`, rather than hoisting every variant used
anywhere in a function. Retain qualification when it clarifies the variant's
origin or resolves a name collision. Use initializer-local imports in `const` or
`static` initializers.

Keep all other imports at module/file scope, including types, traits and
functions; test-module imports remain at that module's scope. General
qualification and use-site readability belong to `code-style-inspector`.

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
covered by `code-style-inspector` and `strong-typing-inspector`; their required
conventions are not optional just because they are easy to fix.
