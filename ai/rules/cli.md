# Command-line interfaces

## Make commands read together

Design related commands as one vocabulary. Name the executable for the domain,
the subcommand for the action and the positional argument for its subject. Use
flags to modify that action. For example, in `rules check src/ --staged`, the
path limits the scope and `--staged` selects the index instead of the working
tree. `rules test` is a separate action, not a mode of `check`.

Use the same verb and flag for the same behavior across commands. Add another
level only when it helps users choose among related operations. Keep parser,
storage and worker details out of public names. Judge the full invocation, not
the number of words or hyphens.

## Make behavior discoverable

- Provide `--help` at each level. Show the accepted arguments, defaults and a
  concrete example. A command group without an action should show its choices.
- Choose safe defaults. Require an explicit action and unambiguous scope for
  destructive operations. Reject incompatible arguments before side effects.
- On invalid input, name the offending argument and show how to correct it.
  Preserve meaningful errors from underlying tools.

## Support scripts as well as people

Send results to stdout and diagnostics, progress and warnings to stderr. For
scripted use, provide structured results with stable fields rather than asking
callers to parse a display table. Keep formatting and color out of machine
output.

Return zero on success and nonzero on failure. Document any additional meanings,
such as a search that found no matches. A warning alone should not turn success
into failure. Report partial failures explicitly so callers know what changed
and whether retrying is safe.

For Nushell implementations, see
[native subcommands](nushell.md#native-subcommands).
