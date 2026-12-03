import assert from "node:assert/strict"
import test from "node:test"
import { transcriptCardCorner } from "./transcript-clock.ts"

import {
  formatTranscriptClock,
  placeTranscriptClock,
} from "./transcript-clock.ts"

test("formats recorded local time with seconds", () => {
  assert.equal(
    formatTranscriptClock(new Date(2026, 0, 2, 3, 4, 5).getTime()),
    "03:04:05",
  )
  assert.match(formatTranscriptClock(0) ?? "", /^\d{2}:\d{2}:\d{2}$/u)
})

test("places a clock in the existing line without moving a trailing icon", () => {
  assert.equal(
    placeTranscriptClock(
      "Nushell            ✓",
      "03:04:05",
      20,
      undefined,
      true,
    ),
    "Nushell   03:04:05 ✓",
  )
  assert.equal(placeTranscriptClock("hello", "03:04:05", 14), "03:04:05 hello")
  assert.equal(placeTranscriptClock("hello", "03:04:05", 13), "hello")
  const padded = "\x1b[48;5;17m Tool          \x1b[49m"
  const measure = (text: string) => text.replace(/\x1b\[[\d;]*m/g, "").length
  assert.match(
    placeTranscriptClock(padded, "03:04:05", 16, measure),
    /Tool 03:04:05/,
  )
})

test("right-aligns the clock inside the existing painted card row", () => {
  const measure = (text: string) => text.replace(/\x1b\[[\d;]*m/g, "").length
  const row = "\x1b[48;5;17m Took 1s            \x1b[49m"
  assert.equal(
    placeTranscriptClock(row, "03:04:05", 20, measure, false, true),
    "\x1b[48;5;17m Took 1s   03:04:05 \x1b[49m",
  )
})

test("uses the last populated painted row, not card padding or outside text", () => {
  assert.equal(
    transcriptCardCorner([
      "",
      "\x1b[48;2;16;37;58m Nushell        \x1b[49m",
      "\x1b[48;2;16;37;58m Took 1s        \x1b[49m",
      "\x1b[48;2;16;37;58m                \x1b[49m",
      "outside",
    ]),
    2,
  )
})

test("omits missing and invalid recorded times", () => {
  assert.equal(formatTranscriptClock(undefined), undefined)
  assert.equal(formatTranscriptClock(Number.NaN), undefined)
  assert.equal(formatTranscriptClock(Infinity), undefined)
})
