import assert from "node:assert/strict"
import test from "node:test"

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

test("right corner keeps trailing resets after the clock on unpadded rows", () => {
  const measure = (text: string) =>
    [...text.replace(/\x1b\[[\d;]*m/gu, "")].reduce(
      (width, char) => width + (char === "界" ? 2 : 1),
      0,
    )
  const row = "\x1b[48;5;17m 界\x1b[49m\x1b[0m"
  assert.equal(
    placeTranscriptClock(row, "03:04:05", 15, measure, false, true),
    "\x1b[48;5;17m 界   03:04:05 \x1b[49m\x1b[0m",
  )
  assert.equal(
    placeTranscriptClock(row, "03:04:05", 12, measure, false, true),
    row,
  )
})

test("omits missing and invalid recorded times", () => {
  assert.equal(formatTranscriptClock(undefined), undefined)
  assert.equal(formatTranscriptClock(Number.NaN), undefined)
  assert.equal(formatTranscriptClock(Infinity), undefined)
})
