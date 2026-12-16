import assert from "node:assert/strict"
import test from "node:test"
import { Either } from "effect"
import { isFibonacciEffort } from "../shared/fibonacci-effort.ts"
import { decodeIssueReference, issueKey } from "./identity.ts"
import { feedbackPolicy as policy } from "./feedback.ts"

const candidate = (number: number, effort: number) => {
  const ref = decodeIssueReference({ repository: "owner/project", number })
  assert.ok(Either.isRight(ref))
  assert.ok(isFibonacciEffort(effort))
  return { issue: ref.right, effort }
}

test("early yields and re-estimation do not erase observed service", () => {
  const small = candidate(1, 1)
  const medium = candidate(2, 2)
  const key = issueKey(small.issue)
  const history = new Map([[key, policy.admit(small)]])
  assert.equal(policy.select([medium, small], history), small)
  let state = policy.admit(small)
  for (let i = 0; i < 4; i++) {
    state = policy.update(policy.update(state, "served"), "dispatched")
  }
  history.set(key, state)
  assert.equal(policy.select([candidate(1, 1), medium], history), medium)
})

test("a waiting outcome eventually outranks a stream of short arrivals", () => {
  const older = candidate(1, 13)
  let state = policy.admit(older)
  for (let i = 2; i <= 20; i++) {
    const fresh = candidate(i, 1)
    const selected = policy.select(
      [fresh, older],
      new Map([[issueKey(older.issue), state]]),
    )
    if (selected === older) return
    state = policy.update(state, "missed")
  }
  assert.fail("older work was starved")
})
