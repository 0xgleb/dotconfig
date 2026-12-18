# TypeScript

## Rules

| Signal                                | Example                                            | Approach                                                                      |
| ------------------------------------- | -------------------------------------------------- | ----------------------------------------------------------------------------- |
| `any` annotation                      | `function f(x: any)`                               | use `unknown` then narrow                                                     |
| Unsafe cast                           | `value as Foo` to silence the compiler             | type guard or fix the type                                                    |
| Double cast escape hatch              | `x as unknown as Foo`                              | almost always a design error                                                  |
| Non-null assertion abuse              | `user!.name` on possibly-undefined                 | narrow or handle `undefined`                                                  |
| Numeric `enum` for a closed set       | `enum Status { Open, Closed }`                     | `type Status = "open" \| "closed"`                                            |
| Boolean-blind flags                   | `render(true, false)`                              | discriminated union or named options                                          |
| Wildcard/no exhaustiveness            | `switch` on union with no `never` default          | add exhaustive `never` check                                                  |
| Impossible states allowed             | `{ loading: boolean; data?: T; error?: E }`        | discriminated union of states                                                 |
| Object literal lacking `as const`     | `const cfg = { mode: "fast" }` widened to `string` | `as const` to narrow                                                          |
| Mutable where readonly fits           | `interface P { id: string }` never mutated         | `readonly id: string`                                                         |
| `as` instead of `satisfies`           | `const r: Record<K,V> = {...} as Record<K,V>`      | use `satisfies` to keep narrow type                                           |
| Stringly-typed ids                    | `userId: string; orderId: string` interchangeable  | branded types                                                                 |
| Class with only static-like methods   | `class Utils { static add() {} }`                  | module-level functions                                                        |
| Class with no real state              | one-method class holding no invariants             | closure or plain function                                                     |
| Duplicated shape                      | re-declaring a subset of an existing type          | `Pick`/`Omit`/`Partial`/`Record`                                              |
| `import` of a type as a value         | `import { User } from "./user"` (type only)        | **STYLE** -- `import type { User }`                                           |
| `namespace` for code organization     | `namespace Foo { ... }`                            | ES modules                                                                    |
| `Function` / `object` / `{}` types    | `cb: Function`                                     | precise signature type                                                        |
| Optional that should be discriminated | `error?: E` paired with a success flag             | model with the union                                                          |
| Untyped `.mjs`/`.js` scripts          | helper or test written in `.mjs` instead of `.ts`  | use typed `.ts` unless a tool/runtime boundary strictly requires `.mjs`/`.js` |

## Useful patterns

- Discriminated union with exhaustive `never` switch
- `unknown` at I/O boundaries narrowed by guards
- `satisfies` to validate without widening
- `as const` for literal config and tuples
- `readonly` fields and `readonly T[]` by default
- Union string literal types instead of enums
- Branded/nominal types for ids and units
- Utility types (`Pick`/`Omit`/`Partial`/`Record`/mapped) deriving shapes
- Template-literal types for structured strings
- User-defined type guards (`x is Foo`) and assertion functions
- `import type` for type-only imports
- Functions/closures where no instance state exists

## Data Clique conventions

- Use strict types. Narrow `unknown` at boundaries; no `any`, unchecked casts,
  non-null assertions or type suppression directives. Use discriminated unions
  instead of enums or parallel state flags. Brand IDs and scaled quantities.
  Prefer `const` arrow functions and immutable values.
