# SolidJS

## Rules

| Signal                                     | Example                                                 | Approach                                  |
| ------------------------------------------ | ------------------------------------------------------- | ----------------------------------------- |
| Destructured props in signature            | `function Card({ title }) {`                            | read `props.title`; severs reactivity     |
| Destructured props in body                 | `const { title } = props`                               | read at use site or `splitProps`          |
| Defaults via destructure                   | `({ size = "lg" }) =>`                                  | `mergeProps({ size: "lg" }, props)`       |
| Effect computing derived state             | `createEffect(() => setFull(\`${first()} ${last()}\`))` | `createMemo`                              |
| Derived value recomputed inline everywhere | repeated `a() * b()` in JSX                             | `createMemo` once                         |
| `.map()` in JSX                            | `{items().map(i => <Li/>)}`                             | `<For each={items()}>`                    |
| `&&` for conditional render                | `{open() && <Modal/>}`                                  | `<Show when={open()}>`                    |
| Signal not called                          | `<p>{count}</p>` or `if (loading)`                      | call it: `count()`                        |
| Stale snapshot of a signal                 | `const v = count(); setTimeout(() => use(v))`           | call `count()` at use site                |
| Dependency-array thinking                  | `createEffect(fn, [dep])`                               | deps auto-tracked; use `on()` if explicit |
| React primitives / mental model            | `useState`, `useEffect`, `useMemo`, `useCallback`       | Solid primitives, no memo-for-stability   |
| Whole-object signal for nested state       | `setUser({ ...user(), name })`                          | `createStore` + path set                  |
| Mutating store in place                    | `store.items.push(x)`                                   | `setStore("items", produce(...))`         |
| Memo used for side effects                 | `createMemo(() => { log(x()) })`                        | `createEffect`                            |
| Timer/listener without cleanup             | `setInterval(...)` in body                              | `onCleanup(() => clearInterval(...))`     |
| `async` component body for data            | `const data = await fetch(...)`                         | `createResource` + `<Suspense>`           |
| `<For>` index treated as number            | `(item, i) => <span>{i}</span>`                         | index is an accessor: `i()`               |
| `<Index>` vs `<For>` misuse                | keyed `<For>` over primitive list that reorders         | `<Index>` keys by position                |

## Useful patterns

- `props.x` read at the point of use
- `createMemo` for derived values
- `<Show>` / `<For>` / `<Switch>`/`<Match>` for control flow
- `createStore` with path/`produce` setters for nested state
- `onCleanup` next to the thing it tears down
- `createResource` + `<Suspense>` + `<ErrorBoundary>` for async
- `splitProps` / `mergeProps` instead of destructuring
- `batch` to group multiple writes
- `on(source, fn, { defer: true })` for explicit/deferred deps
- `untrack` used deliberately to opt out of tracking
- Functional setter form `setCount(c => c + 1)`

## Data Clique conventions

- In SolidJS, preserve reactive reads. Keep server state in the project's query
  or resource primitive. Derive state with `createMemo` rather than
  synchronizing copies. Reserve `createEffect` for imperative interactions and
  explain why each use is necessary in an inline comment. Generate shadcn-solid
  components with the project's CLI.
