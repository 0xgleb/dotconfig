# Code style

## Rules

### Separate declarations and meaningful phases

Separate independent declarations with blank lines. Group related single-line
constant declarations into a compact block without intervening blank lines. Keep
multiline constant declarations outside that block, separated by a blank line;
move a multiline declaration out rather than splitting the single-line block
around it. Apply this convention across languages, not only to Rust. Do not
infer an alphabetical or other ordering rule from grouping alone.

Keep independent function definitions, including `const`-bound helper functions,
separated. Spacing inside their bodies does not substitute for spacing between
declarations.

In Rust, leave a blank line after a multiline `let` binding before the next
statement or tail expression in the same block. A comment alone does not replace
the blank line. No gap is needed before the closing brace.

Within larger bodies, separate meaningful phases: a completed operation chain
from substantial result handling, or validation from subsequent work. Keep tiny
two-three-line bodies compact; an assertion followed by a return does not
mechanically require an intervening blank line. Do not space every statement or
rewrite formatter-controlled layout by taste.

### Import names at the right scope

Import distinctive dependencies at module/file scope when their short names
remain clear at the use site. Shorten paths to improve readability, not to
maximize the number of imports.

Preserve qualification when it explains an operation, type or error's origin
without making the reader jump back to the imports. A local name collision is
not required: `std::fs::read` identifies a filesystem operation, and
`eyre::Result` identifies its error contract. Generic names such as `Error`
remain crate-qualified even when no other `Error` is imported. Keep context such
as `fmt::Result` and `io::Result` rather than treating every unambiguous name as
a candidate for shortening.

Where the language supports local enum-variant imports or bindings, use them
when a match or other local block repeats the same enum qualifier. Prefer the
smallest enclosing scope, such as the beginning of a loop body, rather than
hoisting unrelated variants across a whole function.

Preserve qualification for actual name collisions, isolated constructions and
error returns, useful origin context, and required language/library namespaces.
Do not introduce gratuitous aliases or break a required module API.

### Use readable names and line lengths

Read the whole name as callers see it. Let directories, modules, types and
receivers supply context instead of repeating it. Prefer `order.cancel()` to
`order.cancel_order()` and `accounting::Book` to `accounting::AccountingBook`.
Check the imported form too: if `Book` could also mean an order book, keep the
module qualifier or choose a more specific domain term.

Keep words that distinguish operations or values. `account.available_balance()`
and `account.total_balance()` answer different questions; shortening both to
`balance()` loses information. Prefer familiar domain terms and complete words
to abbreviations or descriptions of implementation steps. If a name lists
several jobs, check whether they belong together.

Judge clarity at the use site, not by counting words or separators. Respect
published names and wire formats when changing internal names. Representation
and newtype choices belong to `types.md`.

Check long embedded SQL queries, JSON snippets and other code that the
configured formatter does not lay out. Use the project's line-length rule where
one exists; otherwise require a readable structure rather than inventing a
numeric limit. Preserve query behavior, exact wire bytes and fixtures whose
layout is part of their contract; propose a layout that does not change those
semantics.

### Keep code and docs ASCII-only

Do not use non-ASCII Unicode characters in Markdown documents, rules, skills,
comments, or source code. Preserve Unicode in rendered UI strings and apply the
Data Clique literal and quotation exceptions below.

### Cite copied definitions precisely

Copied upstream definitions need GitHub permalinks pinned to the full commit and
exact declaration lines. Rough repository paths, moving branches/tags, and
unsupported claims that a copy is audited or pinned are not provenance. This
rule concerns copied definitions, not every locally authored type or API
adapter.

## Data Clique conventions

- Use descriptive names even in closures. Avoid single letters and obscure
  abbreviations. Separate independent declarations and meaningful phases with
  blank lines; group related single-line constants. Keep embedded SQL, JSON and
  macro arguments readable.

- Use ASCII in source, comments, logs, configuration, documentation, commit
  messages and PR titles. This includes doc attributes and code inside
  interpolations. Preserve Unicode in string and character literals, template
  text, JSX text, other UI text and quotations.

- In Markdown, separate independent rules and paragraphs with a blank line. Keep
  short lists of closely related items together.

- Document every public field, including units, provenance and how it differs
  from similar fields. Use implementation comments for rationale, constraints
  and non-obvious external behavior, not narration or issue history.
