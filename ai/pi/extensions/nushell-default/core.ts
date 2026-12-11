import { existsSync } from "node:fs"
import {
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui"
import { Data, Effect } from "effect"

import { breakAtNushellBoundaries } from "./display-boundaries.ts"

export class NushellUnavailableError extends Data.TaggedError(
  "NushellUnavailableError",
)<{
  readonly message: string
}> {}

export type PathExists = (path: string) => boolean

export type PreviewLineWrapper = (line: string, width: number) => string[]

const DEFAULT_NUSHELL_TABLE_WIDTH = 80
const PI_TOOL_CHROME_COLUMNS = 6

export const resolveNushellTableWidth = (
  tuiWidth: number | undefined,
  stdoutColumns: number | undefined,
  stderrColumns: number | undefined,
): number => {
  if (typeof tuiWidth === "number" && Number.isFinite(tuiWidth) && tuiWidth > 0)
    return Math.max(1, Math.floor(tuiWidth))

  const terminalWidth = [stdoutColumns, stderrColumns].find(
    width => typeof width === "number" && Number.isFinite(width) && width > 0,
  )
  return terminalWidth === undefined
    ? DEFAULT_NUSHELL_TABLE_WIDTH
    : Math.max(1, Math.floor(terminalWidth) - PI_TOOL_CHROME_COLUMNS)
}

export const nushellTableWidthPrefix = (width: number): string =>
  `$env.config.hooks.display_output = { table --width ${Math.max(1, Math.floor(width))} }`

const wrapPreviewLine: PreviewLineWrapper = (line, width) => {
  if (line.length === 0) return [""]

  const lines: string[] = []
  let remaining = line
  while (remaining.length > width) {
    let breakAt = -1
    for (let index = width; index > 0; index -= 1) {
      if (/\s/.test(remaining[index] ?? "")) {
        breakAt = index
        break
      }
    }
    if (breakAt < 1) breakAt = width

    const wrappedLine = remaining.slice(0, breakAt).trimEnd()
    lines.push(wrappedLine || remaining.slice(0, width))
    remaining = remaining.slice(breakAt)
    if (/^\s/.test(remaining)) remaining = remaining.trimStart()
  }
  lines.push(remaining)
  return lines
}

const previewGraphemes = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
})
const previewControls =
  /\u001b(?:\[[0-9;]*m|\]8;[^;\u0007\u001b]*;[^\u0007\u001b]*(?:\u0007|\u001b\\)|_[^\u0007\u001b]*(?:\u0007|\u001b\\))/gu
const closePreviewLink = "\u001b]8;;\u001b\\"

const continuePreviewLine = (line: string, width: number): string[] => {
  const rows: string[] = []
  if (/^[ -~]*$/u.test(line)) {
    if (line.length <= width) return [line]
    for (let offset = 0; offset < line.length; offset += width) {
      rows.push(line.slice(offset, offset + width))
    }
    return rows
  }

  const columns = visibleWidth(line)
  if (columns <= width) return [line]
  // Keep unsupported terminal sequences on Pi's compatibility path.
  if (!line.replace(previewControls, "").includes("\u001b")) {
    let row = ""
    let used = 0
    let offset = 0
    const styles = new Set<string>()
    let link = ""
    const append = (text: string) => {
      for (const { segment } of previewGraphemes.segment(text)) {
        const cells = visibleWidth(segment)
        if (used > 0 && used + cells > width) {
          rows.push(row + (link ? closePreviewLink : ""))
          row = [...styles].join("") + link
          used = 0
        }
        row += segment
        used += cells
      }
    }

    for (const match of line.matchAll(previewControls)) {
      append(line.slice(offset, match.index))
      const code = match[0]
      row += code
      if (code.startsWith("\u001b]")) {
        const uri = code.replace(/^\u001b\]8;[^;]*;|(?:\u0007|\u001b\\)$/gu, "")
        link = uri ? code : ""
      } else if (code === "\u001b[0m" || code === "\u001b[m") styles.clear()
      else if (code.startsWith("\u001b[")) {
        styles.delete(code)
        styles.add(code)
      }
      offset = match.index + code.length
    }
    append(line.slice(offset))
    if (row) rows.push(row + (link ? closePreviewLink : ""))
    return rows
  }

  for (let offset = 0; offset < columns;) {
    const fitting = sliceByColumn(line, offset, width, true)
    const row =
      visibleWidth(fitting) > 0 ? fitting : sliceByColumn(line, offset, width)
    rows.push(row)
    offset += Math.max(1, visibleWidth(row))
  }
  return rows
}

export const nushellToolPreviewLines = (
  command: string,
  timeout: number | undefined,
  width: number,
  wrapLine: PreviewLineWrapper = wrapPreviewLine,
  styleLine: (line: string, index: number) => string = line => line,
  expanded = false,
): { header: string; commandLines: string[]; timeoutLines: string[] } => {
  const safeWidth = Math.max(1, Math.floor(width))
  return {
    header: truncateToWidth("󰆍 Nushell", safeWidth, ""),
    commandLines: breakAtNushellBoundaries(command, safeWidth)
      .split("\n")
      .flatMap((line, index) => {
        return styleLine(line, index)
          .split("\n")
          .flatMap(styled =>
            expanded
              ? continuePreviewLine(styled, safeWidth)
              : [truncateToWidth(styled, safeWidth, "…")],
          )
      }),
    timeoutLines: timeout ? wrapLine(`timeout ${timeout}s`, safeWidth) : [],
  }
}

export const resolveNushellPath = (
  home: string | undefined,
  pathExists: PathExists = existsSync,
): Effect.Effect<string, NushellUnavailableError> => {
  const managedPaths = [
    "/run/current-system/sw/bin/nu",
    ...(home ? [`${home}/.nix-profile/bin/nu`] : []),
  ]
  const nushellPath = managedPaths.find(pathExists)
  return nushellPath
    ? Effect.succeed(nushellPath)
    : Effect.fail(
        new NushellUnavailableError({
          message: "Nushell executable was not found",
        }),
      )
}
