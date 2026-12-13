# Svelte

## Patterns to check

| Signal                                              | Example                                           | Approach                                                  |
| --------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| Legacy `$:` in runes mode                           | `$: doubled = count * 2`                          | use `$derived` (or `$effect` if it's a side effect)       |
| `export let` for props in Svelte 5                  | `export let title;`                               | destructure from `$props()`                               |
| `$effect` computing a value                         | `$effect(() => { full = first + last })`          | `let full = $derived(first + last)`                       |
| Effect syncing prop into local state                | `$effect(() => { local = prop })`                 | `$derived(prop)` or `$bindable`                           |
| `<slot />` / named slots in new code                | `<slot name="header" />`                          | `{#snippet}` + `{@render header()}`                       |
| `createEventDispatcher`                             | `const d = createEventDispatcher()`               | callback props (`onsave={...}`)                           |
| `on:click` directive in runes mode                  | `<button on:click={fn}>`                          | `onclick={fn}`                                            |
| `writable()` for component-local state              | store used only inside one component              | `$state`                                                  |
| Manual `store.subscribe` + unsubscribe              | hand-managed subscription in a component          | `$store` auto-subscription                                |
| Plain `let` mutated expecting reactivity            | `let count = 0; count++` driving UI in runes mode | `let count = $state(0)`                                   |
| `$state` for a purely derived value                 | `let total = $state(0)` then set in effect        | `$derived`                                                |
| Multi-step logic crammed into `$derived`            | nested ternaries to stay one expression           | `$derived.by(() => {…})`                                  |
| String-built class attribute                        | `class={active ? 'on' : ''}`                      | `class:on={active}` (or class object)                     |
| Inline style string interpolation                   | `style="color: {c}"`                              | `style:color={c}`                                         |
| Hand-wired two-way binding                          | `value={x} oninput={e => x = e.target.value}`     | `bind:value={x}`                                          |
| `new Component({ target })` in Svelte 5             | client instantiation old API                      | `mount(Component, { target })`                            |
| Reactive `$state` passed to a non-Svelte lib        | spreading a proxy into a chart/3rd-party API      | `$state.snapshot(value)`                                  |
| Mixing `export let` and `$props()` / `$:` and runes | half-migrated component                           | commit to one model                                       |
| `onMount` only to start a derivation                | lifecycle hook doing derived work                 | `$derived` (reserve `onMount`/`$effect` for real effects) |

## Useful patterns

- `$derived` / `$derived.by` for computed values
- `$props()` destructured with defaults and `...rest`
- `$bindable()` for legitimately two-way props
- `{#snippet}` + `{@render}` for content projection
- Callback props for child-to-parent communication
- `$state` for component-local state
- Shared runes in a `.svelte.ts` module
- `$effect` with a returned cleanup function
- `class:` / `style:` / `bind:` directives
- `$state.raw` for large replace-wholesale data
- `$state.snapshot` when handing state to external code
