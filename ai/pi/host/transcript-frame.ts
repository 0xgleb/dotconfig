import {
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui"
import { placeTranscriptClock } from "./transcript-clock.ts"

export const transcriptClockInset = 4

export const transcriptColumns = (
  left: string,
  right: string,
  width: number,
  fill = " ",
  paintFill = (text: string) => text,
): string => {
  if (width <= 0) return ""
  const rightWidth = visibleWidth(right)
  if (!right || rightWidth + 3 > width) {
    const title = truncateToWidth(left, width, "…")
    const gap = width - visibleWidth(title)
    return fill === " " || gap === 0
      ? title
      : title + " " + paintFill(fill.repeat(gap - 1))
  }

  const title = truncateToWidth(left, width - rightWidth - 2, "…")
  const gap = width - visibleWidth(title) - rightWidth
  return title + " " + paintFill(fill.repeat(gap - 2)) + " " + right
}

export const transcriptTextInset = (outputPad: number): number =>
  Math.min(4, Math.max(2, outputPad)) + 2

export const stampTranscriptRows = (
  rows: readonly string[],
  clock: string,
  width: number,
): string[] => {
  const first = rows.findIndex(
    row => stripTerminalSequences(row).trim().length > 0,
  )
  if (first < 0 || visibleWidth(clock) + transcriptClockInset > width)
    return [...rows]
  const last = rows.findLastIndex(
    row => stripTerminalSequences(row).trim().length > 0,
  )
  const result = [...rows]
  // Keep the timestamp on the text when possible; a long first line should
  // never produce a loose timestamp above the turn.
  for (const index of new Set([first, last])) {
    const row = rows[index]
    const stamped = placeTranscriptClock(
      row,
      clock,
      width,
      visibleWidth,
      false,
      true,
      transcriptClockInset,
    )
    if (stamped === row) continue
    result[index] = stamped
    return result
  }
  result.splice(
    last + 1,
    0,
    " ".repeat(width - visibleWidth(clock) - transcriptClockInset) + clock,
  )
  return result
}
