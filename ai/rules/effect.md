# Effect

## Rules

| Signal                                      | Example                                             | Approach                               |
| ------------------------------------------- | --------------------------------------------------- | -------------------------------------- |
| `throw` inside an Effect                    | `Effect.gen(function* () { throw new Error(...) })` | `Effect.fail(new MyError(...))`        |
| Plain class / `Error` for domain failures   | `class NotFound extends Error {}`                   | `Data.TaggedError("NotFound")<{...}>`  |
| Widened error channel                       | `Effect<User, Error>` or `Effect<User, unknown>`    | union of tagged errors                 |
| Raw `try/catch` around throwing code        | `try { parse() } catch (e) {}`                      | `Effect.try({ try, catch })`           |
| Bare `await` / raw Promise inside Effect    | `const r = await fetch(url)`                        | `Effect.tryPromise({ try, catch })`    |
| `Effect.promise` on a Promise that can fail | wraps `fetch` but ignores rejection                 | `Effect.tryPromise` with typed `catch` |
| Service threaded as a function argument     | `fn(db, logger, ...args)` everywhere                | `Context.Tag` + `Layer`                |
| `new ServiceImpl()` wired by hand           | constructing deps manually at call sites            | build a `Layer`, `Effect.provide` it   |
| `runPromise`/`runSync` deep in logic        | running an Effect inside a helper                   | return the Effect, run at the edge     |
| `flatMap` pyramid for sequential code       | nested `.pipe(Effect.flatMap(...))` ladder          | `Effect.gen` with `yield*`             |
| `Effect.gen` wrapping a single transform    | `gen` that just does one `map`                      | **STYLE** -- `Effect.map` / `pipe`     |
| `Promise.all` for parallelism               | `await Promise.all([...])`                          | `Effect.all([...], { concurrency })`   |
| `Effect.all` where parallel was intended    | default-sequential array of effects                 | add `{ concurrency }`                  |
| `let` mutated across effects                | shared mutable counter/accumulator                  | `Ref`                                  |
| Manual open / `finally` close               | resource freed in a `finally` block                 | `Effect.acquireRelease` + `Scope`      |
| `JSON.parse(...) as Foo` at a boundary      | trusting external shape via cast                    | `Schema.decodeUnknown(Foo)`            |
| `catchAll(() => Effect.succeed(fallback))`  | swallowing every failure blindly                    | `catchTag` for the recoverable one     |
| `Effect.orDie` to quiet a known error       | turning a handled error into a defect               | keep it in `E`, handle explicitly      |
| `.then()` / treating an Effect as a Promise | `myEffect.then(...)`                                | Effects are lazy; compose then run     |
| Ignoring the `R` channel                    | running with unmet requirements                     | provide the Layer it needs             |

## Useful patterns

- `Effect<A, E, R>` with an explicit tagged-error union in `E`
- `Data.TaggedError` / `Schema.TaggedError` for domain errors
- Services as `Context.Tag`, implementations as `Layer`
- `Effect.gen` for sequential flow, `pipe` for composition
- `Effect.tryPromise` / `Effect.try` with a typed `catch` mapping
- `Effect.all` / `Effect.forEach` with an explicit `concurrency`
- `Effect.acquireRelease` (or `Scope`) for resource safety
- `Ref` for shared mutable state
- `Schema.decodeUnknown` decoding input at the boundary
- `catchTag` / `catchTags` for targeted recovery
- `runPromise`/`runMain` only in the entrypoint or tests
- Layers composed with `Layer.provide` / `Layer.merge`

## Data Clique conventions

- Use Effect for all asynchronous operations. Import submodules such as
  `effect/Effect`, never the barrel. Return typed, tagged errors with
  `Effect.fail`. Use `Effect.try` or `Effect.tryPromise` only to translate a
  throwing external API.

- Do not use `throw`, `Promise.reject` or `try/catch` outside documented
  exceptions in context hooks, application bootstrap or imperative third-party
  callbacks.

- Route HTTP through the project's typed client instead of raw `fetch`. Forward
  cancellation and map errors to meaningful UI messages at the boundary.
