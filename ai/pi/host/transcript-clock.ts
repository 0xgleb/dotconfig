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

export const clockContentRow = (
  lines: readonly string[],
  clock: string,
  width: number,
  measure: (text: string) => number,
  preferred?: number,
): string[] | undefined => {
  const content = lines.flatMap((line, index) =>
    measure(line.replace(/\s/gu, "")) > 0 ? [index] : [],
  )
  const first = content[0]
  const last = content.at(-1)
  for (const index of new Set([preferred, first, last])) {
    if (index === undefined) continue
    const line = lines[index]
    if (!line || line.includes("\x1b_G")) continue
    const placed = placeTranscriptClock(
      line,
      clock,
      width,
      measure,
      index === first,
      true,
    )
    if (placed !== line) {
      const result = [...lines]
      result[index] = placed
      return result
    }
  }
  return undefined
}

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
  if (gap && rightAlign) {
    const space = width - measure(gap[1]) - measure(gap[3]) - clockWidth - 1
    if (space >= 2) return `${gap[1]}${" ".repeat(space)}${clock} ${gap[3]}`
    return line
  }
  if (gap && gap[2].length >= clockWidth + 2) {
    return `${gap[1]}${" ".repeat(gap[2].length - clockWidth - 1)}${clock} ${gap[3]}`
  }
  const leading = /^ */u.exec(line)?.[0] ?? ""
  const padding = / +(?=(?:\u001b\[[\d;]*m)*$)/u.exec(line)
  if (rightAlign) {
    const suffix = /(?:\x1b\[[\d;]*m)*$/u.exec(line)?.[0] ?? ""
    const body = line.slice(0, line.length - suffix.length).trimEnd()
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
