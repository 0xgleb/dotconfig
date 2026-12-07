import {
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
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

export const stampUserTranscriptRows = (
  rows: readonly string[],
  clock: string,
  cardWidth: number,
  outerInset: number,
): { body: readonly string[]; metadata: string } => {
  if (!clock) return { body: rows, metadata: "" }
  // The common guide starts at the terminal edge, not at the card edge.
  const rightPad = Math.max(0, transcriptClockInset - outerInset)
  const place = (row: string) =>
    placeTranscriptClock(
      row,
      clock,
      cardWidth,
      visibleWidth,
      false,
      true,
      rightPad,
    )

  if (rows.length === 1) {
    const first = rows[0]!
    const inline = place(first)
    if (inline !== first) return { body: [inline], metadata: "" }
  }
  return { body: rows, metadata: place("") }
}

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

// OpenAI's compact summaries use standalone bold titles. Do not mistake a
// longer summary (or a different provider's thinking) for an already-folded run.
export const openAiThinkingTitles = (
  provider: string,
  api: string,
  blocks: readonly string[],
): string[] | undefined => {
  if (
    (provider !== "openai" && provider !== "openai-codex") ||
    (api !== "openai-responses" && api !== "openai-codex-responses")
  )
    return undefined
  const parts = blocks.flatMap(block => block.trim().split(/\n[ \t]*\n/u))
  const titles = parts.map(part =>
    /^\*\*([^*\r\n\p{Cc}]{1,120})\*\*$/u.exec(part.trim())?.[1]?.trim(),
  )
  return titles.length && titles.every((title): title is string => !!title)
    ? titles
    : undefined
}

// The header clock shares the user/tool clock guide. Title-only provider
// summaries are already compact, so the card never hides or truncates them.
export const renderThinkingTitleCard = (
  titles: readonly string[],
  heading: string,
  clock: string,
  width: number,
  paintRail: (value: string) => string,
): string[] => {
  if (width <= 0) return []
  const inset = transcriptClockInset
  const interior = width - 2 * inset
  if (interior < 12)
    return titles.flatMap(title => wrapTextWithAnsi(title, width))

  const inline =
    titles.length === 1 &&
    visibleWidth(titles[0]!) + (clock ? visibleWidth(clock) + 2 : 0) <= interior
  const header = (left: string, start: string, end: string) =>
    " " +
    paintRail(start) +
    " " +
    transcriptColumns(left, clock, interior, "─", paintRail) +
    " " +
    paintRail(end) +
    " "
  if (inline) return [header(titles[0]!, "╶─", "─╴")]

  const side = paintRail("│")
  const body = titles
    .flatMap(title => wrapTextWithAnsi(title, interior))
    .map(
      row =>
        " " +
        side +
        "  " +
        row +
        " ".repeat(interior - visibleWidth(row)) +
        "  " +
        side +
        " ",
    )
  return [
    header(heading, "╭─", "─╮"),
    ...body,
    " " + paintRail("╰" + "─".repeat(width - 4) + "╯") + " ",
  ]
}
