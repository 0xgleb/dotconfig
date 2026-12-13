# functional code

## Patterns to check

| Signal                                            | Example                                                                  | Approach                                                       |
| ------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------- |
| Side effect inside `map`/`filter`/`reduce`        | `xs.map(x => { total += x; return f(x) })` / `.map(\|x\| { log(x); x })` | keep the transform pure; do effects in a separate pass         |
| In-place mutation of shared data                  | `arr.sort()` / `vec.push(..)` on a caller-owned value                    | return a new collection (`[...arr].sort()`, build a new `Vec`) |
| Exception for control flow                        | `throw new NotFoundError()` to signal absence                            | `Option`/`Either`/`Result`/`Effect.fail`                       |
| Manual loop + mutable accumulator                 | `let mut total = 0; for x in v { total += x }`                           | `v.iter().sum()` / `reduce` / `fold`                           |
| Partial function on some inputs                   | `function head(a){ return a[0] }` (undefined on empty)                   | return `Option`/`Maybe`                                        |
| `null`/`undefined` as sentinel                    | `return null` for "missing"                                              | `Option` / `Option.fromNullable`                               |
| Reassignment where a binding fits                 | `let mut x = ..; x = ..` / `let` then reassigned                         | immutable binding (`const`, `let` w/o `mut`)                   |
| Boolean blindness for state                       | `{ isLoading, isError, isDone }` flag soup                               | discriminated union / sum type                                 |
| Invalid states representable                      | optional fields only valid together                                      | model with a sum type                                          |
| Promise/throw for an expected failure (TS/Effect) | `async` fn that throws on a normal outcome                               | `Effect` with typed error channel / `Either`                   |
| `try/catch` returning a default                   | `try { .. } catch { return [] }`                                         | typed error; decide at the edge                                |
| IO mixed into logic (no core/shell split)         | one body reads a file, transforms, and writes                            | pure core + thin imperative shell                              |
| Imperative block instead of composition           | nested `if`/loops mutating locals                                        | `pipe`/`flow` of small pure functions                          |
| Reassigning a function parameter                  | `param = param \|\| default`                                             | derive a new local binding                                     |
| Non-exhaustive match on a tagged union            | `_ =>` swallowing new variants                                           | handle every case explicitly                                   |
| Impure builtin in a pure context (nix)            | `builtins.currentTime` / `builtins.getEnv` as a derivation input         | pass it as an explicit argument; keep it reproducible          |
| `mut` loop where a pipeline fits (nushell)        | `mut acc = 0; for x in $xs { .. }`                                       | `$xs \| reduce -f 0 {..}` / `each`                             |

## Useful patterns

- Pure transformation pipelines (`map`/`filter`/`reduce`, no side effects)
- Sum types / discriminated unions modeling the domain
- `Result`/`Option`/`Either` for fallible operations
- Total functions — every case handled, no throw on edge inputs
- `pipe`/`flow` composition of small functions
- Immutable bindings (`const`, `readonly`, `let` without `mut`)
- Functional core, imperative shell separation
- `Effect` for explicitly tracked side effects (TS)
- `Option.fromNullable` / no `null` sentinels
- Higher-order functions for reuse
- Exhaustive pattern matching
- nushell `reduce`/`each` pipelines over `mut` loops
