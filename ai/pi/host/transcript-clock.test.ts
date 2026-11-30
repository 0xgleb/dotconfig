import assert from "node:assert/strict"
import test from "node:test"

import { formatTranscriptClock } from "./transcript-clock.ts"

test("formats recorded local time with seconds", () => {
  assert.equal(
    formatTranscriptClock(new Date(2026, 0, 2, 3, 4, 5).getTime()),
    "03:04:05",
  )
  assert.match(formatTranscriptClock(0) ?? "", /^\d{2}:\d{2}:\d{2}$/u)
})

test("omits missing and invalid recorded times", () => {
  assert.equal(formatTranscriptClock(undefined), undefined)
  assert.equal(formatTranscriptClock(Number.NaN), undefined)
  assert.equal(formatTranscriptClock(Infinity), undefined)
})
