# Test

1. **Tests must verify behavior the business cares about.** If the test breaking
   wouldn't indicate a real bug that affects users, it's noise.
2. **Real data over mocks.** Mocks are acceptable only at true I/O boundaries
   (network, filesystem, clock). Mocking your own domain objects, services, or
   helpers is a design smell — the test is coupled to implementation, not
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
   they fail. But don't take this to the extreme of one assertion per test —
   asserting multiple facets of a single behavior is fine.
8. **Test names should describe behavior, not methods.** `test_user_login` is
   vague. `test_expired_token_returns_401_and_clears_session` tells you what
   broke.

## Map changed behavior to relevant tests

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

If no test files changed, read tests relevant to the changed behavior anyway.
Flag a concrete uncovered contract only after checking existing coverage.
Missing test-file changes alone are not a finding. Unread required evidence is
incomplete coverage, not absence or success. For an unimplemented proposal,
assess testable acceptance criteria rather than demanding executable tests.

## Read and analyze each test file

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

### Red flags (likely useless tests)

These are inspection signals, not automatic deletion rules. Identify the owned
contract and the defect the assertions detect before recommending DELETE, WEAK
or KEEP. Framework-supplied mechanisms can still carry project-owned wiring,
schema, mapping and invariant behavior.

| Signal                                                  | Example                                                         | Verdict                                                   |
| ------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------- |
| Trivial accessor/constructor without an owned invariant | Assignment followed by reading the same field                   | **DELETE** only when retesting language mechanics         |
| Mocks the thing being tested                            | Mocking the service under test, asserting mock was called       | **DELETE** — tests the mock                               |
| Retests unchanged framework mechanics                   | Default response without an owned wiring/configuration contract | **DELETE** unless real project behavior is protected      |
| Asserts only that code doesn't crash                    | `assert_nothing_raised { foo.bar() }`                           | **WEAK** — catch real outputs                             |
| Mock output echoed without an owned contract            | Mocked domain logic returns the expected result                 | **DELETE** when no real application behavior is exercised |
| Tests private/internal API surface                      | Reaching into internals, will break on refactor                 | **FRAGILE** — test via public API                         |
| Snapshot test with no assertion of meaning              | `assert_snapshot!(output)` with 500-line snapshot               | **SUSPICIOUS** — prone to rubber-stamp updates            |

### Green flags (valuable tests)

KEEP requires meaningful assertions protecting a project contract. Real data, a
database or multiple layers alone do not establish value.

| Signal                                                                   | Verdict  |
| ------------------------------------------------------------------------ | -------- |
| Tests an edge case in business logic                                     | **KEEP** |
| Real fixtures expose an owned mapping, invariant or persistence contract | **KEEP** |
| Tests error handling paths that affect users                             | **KEEP** |
| Tests a race condition or concurrency issue                              | **KEEP** |
| Integration test through multiple real layers                            | **KEEP** |
| Tests a calculation / algorithm correctness                              | **KEEP** |
| Tests a state machine transition                                         | **KEEP** |
