# Nushell

## Patterns to check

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
| Redundant `echo` to emit a value            | `echo $value`                                  | **STYLE** — just `$value`             |
| Bare-string error / silent failure          | returning `"error: ..."` on failure            | `error make {msg: ..}`                |
| `&&` / `\|\|` as command chains             | treating them like bash                        | `;` to sequence, `and`/`or` on values |
| Splitting CSV/JSON-shaped text by hand      | `split row ","` over real CSV                  | `from csv` / `from json`              |
| `where ... \| length` then `> 0`            | existence check via count                      | **STYLE** — `any {\|r\| ...}`         |
| `def --wrapped` candidate hand-rolled       | wrapper re-declaring every flag                | `def --wrapped` + `...$rest`          |
| `let` for a `use`/`source` path             | `let p = ..; use $p`                           | `const p = ..`                        |
| `get -i` / `--ignore-errors`                | deprecated ignore-errors flag                  | `?` cell-path or `get -o`             |
| `reduce` without `--fold`                   | seeds from first elem, breaks on empty         | `reduce --fold $init`                 |
| Float equality on precise values            | `$amount == 0.1`                               | floats are approximate                |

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
