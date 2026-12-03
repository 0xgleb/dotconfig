export const formatTranscriptClock = (
  timestamp: number | undefined,
): string | undefined => {
  if (typeof timestamp !== "number") return undefined
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return undefined
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, "0"))
    .join(":")
}

export const transcriptCardCorner = (lines: readonly string[]): number =>
  lines.findLastIndex(
    line =>
      /\x1b\[49m(?:\x1b\[0m)?$/u.test(line) &&
      /\S/u.test(line.replace(/\x1b\[[\d;]*m/gu, "")),
  )

export const placeTranscriptClock = (
  line: string,
  clock: string,
  width: number,
  measure: (text: string) => number = text => text.length,
  besideOutcome = false,
  rightAlign = false,
): string => {
  const gap = besideOutcome
    ? /(^.*?)( {2,})((?:\u001b\[[\d;]*m)*[✓󰀪✗✕×](?:\u001b\[[\d;]*m)* *)$/u.exec(
        line,
      )
    : null
  const clockWidth = measure(clock)
  if (gap && gap[2].length >= clockWidth + 2) {
    return `${gap[1]}${" ".repeat(gap[2].length - clockWidth - 1)}${clock} ${gap[3]}`
  }
  const leading = /^ */u.exec(line)?.[0] ?? ""
  const padding = / +(?=(?:\u001b\[[\d;]*m)*$)/u.exec(line)
  if (rightAlign) {
    const body = padding ? line.slice(0, padding.index) : line
    const suffix = padding ? line.slice(padding.index + padding[0].length) : ""
    const space = width - measure(body) - clockWidth - 1
    return space >= 1 ? `${body}${" ".repeat(space)}${clock} ${suffix}` : line
  }
  if (
    padding &&
    padding[0].length >= clockWidth + 1 &&
    measure(line) <= width
  ) {
    return `${line.slice(0, padding.index)} ${clock}${" ".repeat(padding[0].length - clockWidth - 1)}${line.slice(padding.index + padding[0].length)}`
  }
  const result = `${leading}${clock} ${line.trimEnd().slice(leading.length)}`
  return measure(result) <= width ? result : line
}
