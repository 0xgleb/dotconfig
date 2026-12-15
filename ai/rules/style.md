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

Names should communicate a value's role at the use site. Avoid unclear names and
unexplained abbreviations; representation and newtype choices belong to
`types.md`.

Check long embedded SQL queries, JSON snippets and other code that the
configured formatter does not lay out. Use the project's line-length rule where
one exists; otherwise require a readable structure rather than inventing a
numeric limit. Preserve query behavior, exact wire bytes and fixtures whose
layout is part of their contract; propose a layout that does not change those
semantics.

### Keep code and docs ASCII-only

Do not use non-ASCII Unicode characters in Markdown documents, rules, skills,
comments, or source code. The only exception is string literals in code where
Unicode is part of rendered UI.

### Cite copied definitions precisely

Copied upstream definitions need GitHub permalinks pinned to the full commit and
exact declaration lines. Rough repository paths, moving branches/tags, and
unsupported claims that a copy is audited or pinned are not provenance. This
rule concerns copied definitions, not every locally authored type or API
adapter.
