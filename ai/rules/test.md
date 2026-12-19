# Test

1. **Tests must verify behavior the business cares about.** If the test breaking
   wouldn't indicate a real bug that affects users, it's noise.
2. **Real data over mocks.** Mocks are acceptable only at true I/O boundaries
   (network, filesystem, clock). Mocking your own domain objects, services, or
   helpers is a design smell -- the test is coupled to implementation, not
   behavior.
3. **Test owned invariants, not language mechanics.** Trivial field assignment
   or generated accessors need no test of the language. Smart constructors,
   validation and compatibility rules are project behavior and need assertions.
4. **Distinguish framework mechanics from application contracts.** Do not retest
   unchanged ORM or router internals. Test project-owned serialization,
   mappings, configuration, registration and routing when assertions detect a
   real wiring or boundary defect. Save/load and HTTP tests are not useless by
   mechanism.
5. **Coverage needs meaningful assertions.** Neither high coverage percentages
   nor real infrastructure prove protection. Use the smallest test that
   exercises the real owned behavior and would fail on the claimed defect.
6. **Tests should survive refactors.** If renaming an internal method or
   restructuring a module breaks the test (without changing behavior), the test
   is testing implementation details and is a maintenance burden.
7. **One behavior per test.** Tests asserting unrelated things are opaque when
   they fail. But don't take this to the extreme of one assertion per test --
   asserting multiple facets of a single behavior is fine.
8. **Test names should describe behavior, not methods.** `test_user_login` is
   vague. `test_expired_token_returns_401_and_clears_session` tells you what
   broke.

## Behavior coverage

Intentional capability removal does not itself require replacement tests. Retire
feature-only tests and fixtures, assess retained contracts, and do not request
absence-only tests or inventories of retired names. Negative coverage for
current behavior, compatibility and security boundaries remains valuable.

Identify changed retained behaviors and their relevant existing or changed
tests. Detect executable tests by these signals; prose proposals in `spec/` are
not test files merely because of their location:

- Files in `tests/`, `test/`, `__tests__/`, `spec/` directories
- Files matching `*_test.*`, `*_spec.*`, `test_*.*`, `*.test.*`, `*.spec.*`
- Files containing test annotations/macros (`#[cfg(test)]`, `#[test]`,
  `describe(`, `it(`, `test(`, `@Test`, `def test_`, `func Test`)

Missing test-file changes alone do not prove a coverage gap; check existing
coverage for the changed behavior before concluding a contract is uncovered. For
an unimplemented proposal, require testable acceptance criteria rather than
executable tests.

## Test quality

Read relevant test files in full, not just changed hunks. Read their production
entrypoints and domain implementations so you know which behavior they exercise.

For each changed retained behavior, identify:

- **Happy path:** real inputs reach the actual implementation and assertions
  establish the intended result and meaningful persisted or external effects.
- **Relevant error paths:** malformed inputs and reachable failures produce the
  specified typed/error outcome, preserve or reconcile state, and obey recovery
  and partial-effect contracts. Unreachable mock errors do not prove coverage.
- **Assertion strength:** success cannot skip assertions; error cases cannot
  pass on unrelated failures. Call counts and test totals are not outcome
  assertions. Bounded negative controls can expose false confidence; never use
  live systems.
- **Coverage limits:** distinguish inspection from execution. Name meaningful
  untested or unverified paths without inventing failures for infallible logic.

Use real domain code, including project-required event/trait boundaries. Replace
I/O at its boundary, not the behavior under test. Evaluate each relevant test
against the following criteria:

### Anti-patterns (weak or useless tests)

Identify the owned contract and the defect the assertions detect before removing
a test; framework-supplied mechanisms can still carry project-owned wiring,
schema, mapping, and invariant behavior.

| Anti-pattern                                            | Example                                                         | Guidance                                              |
| ------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------- |
| Trivial accessor/constructor without an owned invariant | Assignment followed by reading the same field                   | Avoid retesting language mechanics                    |
| Mocks the thing being tested                            | Mocking the service under test, asserting mock was called       | Test real behavior, not the mock                      |
| Retests unchanged framework mechanics                   | Default response without an owned wiring/configuration contract | Test only project-owned behavior                      |
| Asserts only that code doesn't crash                    | `assert_nothing_raised { foo.bar() }`                           | Assert concrete outputs and effects                   |
| Mock output echoed without an owned contract            | Mocked domain logic returns the expected result                 | Exercise real domain logic                            |
| Tests private/internal API surface                      | Reaching into internals, will break on refactor                 | Test via public API                                   |
| Snapshot test with no assertion of meaning              | `assert_snapshot!(output)` with 500-line snapshot               | Assert specific invariants instead of giant snapshots |

### Valuable tests

Tests earn their keep through meaningful assertions protecting a project
contract (real data, a database, or multiple layers alone do not establish
value):

- Edge cases in business logic.
- Real fixtures exercising an owned mapping, invariant, or persistence contract.
- Error handling paths that affect users.
- Race conditions and concurrency invariants.
- Integration paths through multiple real layers.
- Calculation and algorithm correctness.
- State machine transitions.

## Data Clique conventions

- Follow the [development workflow](../docs/workflow.md) to choose the starting
  test, reproduce a failure and verify the fix.

- Prefer property tests for invariants and unit tests for edge cases. Exercise
  valid and malformed inputs, exact failures and prohibited effects. Use
  integration tests for component interactions and end-to-end tests for startup,
  recovery and orchestration through public interfaces. Mock external systems,
  not the behavior under test.

- A public library API alone does not make a test an integration test. Keep Rust
  unit and `proptest` cases beside the implementation. Reserve `tests/` for
  integration and end-to-end coverage. In both locations, group tests, test-only
  imports, helpers and fixtures in a flat `#[cfg(test)] mod tests`, not at the
  crate root. Verify structured log fields and levels with `tracing-test`.

- Assert exact values and error variants, not just `is_ok`, `is_err` or
  `is_some`. Compare serialized output against independent literals, never the
  same serializer applied to the expected type.
