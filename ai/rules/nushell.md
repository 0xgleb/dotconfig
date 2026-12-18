# Nushell

## Rules

| Signal                                      | Example                                        | Approach                              |
| ------------------------------------------- | ---------------------------------------------- | ------------------------------------- |
| Builtin shadows the intended binary         | `ls -l` expecting system `ls` semantics        | use `^ls -l` for the external binary  |
| String-parsing structured output            | `^ls -l \| lines \| split column " "`          | `ls` returns a table                  |
| `from json` after `open file.json`          | `open x.json \| from json`                     | `open` parses by extension            |
| `complete` on an internal command           | `do { open x.json } \| complete`               | internal; use `try`/`catch`           |
| External output captured without `complete` | `let r = (tool); if $env.LAST_EXIT_CODE...`    | `do { tool } \| complete`             |
| `for` loop building a list                  | `mut a = []; for x in $xs { $a = ($a ++ ..) }` | `each`/`reduce`                       |
| `mut` never reassigned                      | `mut x = 5` used read-only                     | `let x = 5`                           |
| Unsafe access on optional data              | `$rec.field` when field may be absent          | `$rec.field?` (+ `default`)           |
| Non-interpolated `$var` in a string         | `"hello $name"` (literal)                      | `$"hello ($name)"`                    |
| `print` to return data                      | `print $result` as the last line               | return the value                      |
| Redundant `echo` to emit a value            | `echo $value`                                  | **STYLE** -- just `$value`            |
| Bare-string error / silent failure          | returning `"error: ..."` on failure            | `error make {msg: ..}`                |
| `&&` / `\|\|` as command chains             | treating them like bash                        | `;` to sequence, `and`/`or` on values |
| Splitting CSV/JSON-shaped text by hand      | `split row ","` over real CSV                  | `from csv` / `from json`              |
| `where ... \| length` then `> 0`            | existence check via count                      | **STYLE** -- `any {\|r\| ...}`        |
| `def --wrapped` candidate hand-rolled       | wrapper re-declaring every flag                | `def --wrapped` + `...$rest`          |
| `let` for a `use`/`source` path             | `let p = ..; use $p`                           | `const p = ..`                        |
| `get -i` / `--ignore-errors`                | deprecated ignore-errors flag                  | `?` cell-path or `get -o`             |
| `reduce` without `--fold`                   | seeds from first elem, breaks on empty         | `reduce --fold $init`                 |
| Float equality on precise values            | `$amount == 0.1`                               | floats are approximate                |

## Native subcommands

For [command-line interfaces](cli.md), declare `main` subcommands with typed
signatures rather than dispatching on an action string. Nushell can then parse
arguments and generate help for each action. Document parameters and flags where
they are declared. Return records or tables for downstream pipelines.

Example script interface, with the implementation functions omitted:

```nu
# Check sources in the working tree or index.
def "main check" [
    path?: path  # Limit checks to this file or directory.
    --staged    # Read the Git index instead of the working tree.
] {
    check sources $path --staged=$staged
}

# Explain a diagnostic by its rule name.
def "main explain" [rule: string] {
    explain rule $rule
}

def main [] { help main }
```

## Read an operation from its entry point

Use spaces between command words, hyphens within compound nouns and snake case
for parameters and variables. Apply this to internal commands too. For example,
`validate vm identity $vm $vm_id` checks a particular VM and
`validate boot-disk $vm` checks its disk. Preserve external field names.

Show prerequisites, effects and results in execution order. Keep destructive
operations behind explicit commands, never the fallthrough of unrelated cases.
Put public commands first where Nushell name resolution permits. Keep transport,
authentication and fixture injection at the request boundary. Use named flags
for optional inputs instead of positional placeholders.

```nu
def "main terminate" [vm_id: string] {
    let vm = (get development-vm)

    validate vm identity $vm $vm_id
    validate security-group
    validate network $vm
    validate boot-disk $vm

    let receipt = (api post $'vms/($vm.id)/terminate' --idempotency-key $'terminate-($vm.id)')

    validate termination receipt $receipt $vm.id
    $receipt | select id acceptedStatus retainedResources
}
```

- Split unrelated invariants into separate checks. Validators produce no output
  on success and raise `error make` naming the failed invariant on failure.
  Return values from queries and transformations. Use typed signatures to make
  these contracts clear.
- Follow the [spacing rules](style.md). Expand conditionals that perform work or
  raise errors. Give each field in a large record and each stage in a long
  pipeline its own line. Extract helpers for meaningful operations, not to meet
  a line count.
- In tests, name scenarios by behavior, share fixture builders and separate
  setup, execution and assertions. For example, `test mismatched vm` should
  supply a different ID and verify rejection before any termination request.

## Useful patterns

- `open file.json` letting the extension parse
- `each`/`where`/`reduce`/`filter` pipelines
- `par-each` for independent parallel work
- `do { ext } | complete` for external capture
- `try`/`catch` around internal commands
- `?` cell paths with `default` for optional data
- `error make` with `msg`/`label`/`help`
- `def --wrapped` for passthrough wrappers
- Named-param closures `{|x| ...}`
- `let` for values, `mut` only for real accumulation
- `$"...($expr)..."` interpolation
- `export const` / `export def` for shared definitions
