import { visibleWidth } from "@earendil-works/pi-tui"
import { alignChromeLine, chromeInset } from "../shared/chrome.ts"

export interface FooterPresentation {
  /** Working-directory label as displayed in the footer. */
  readonly cwd: string
  /** Current Git branch, if the session has one. */
  readonly branch?: string | undefined
  /** Identifier of the selected model. */
  readonly modelId: string
  /** Reasoning level to show beside the model, when available. */
  readonly thinkingLevel?: string | undefined
  /** Context utilization as a percentage from the session, when known. */
  readonly contextPercent?: number | undefined
  /** Total context capacity in tokens. */
  readonly contextWindow: number
}

const SEPARATOR = " · "

const formatTokens = (count: number): string => {
  if (count < 1_000) return `${count}`
  if (count < 10_000) return `${(count / 1_000).toFixed(1)}k`
  if (count < 1_000_000) return `${Math.round(count / 1_000)}k`
  if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`
  return `${Math.round(count / 1_000_000)}M`
}

export const alignFooterLine = (footer: string, width: number): string =>
  alignChromeLine(footer, width)

export const formatFooter = (
  input: FooterPresentation,
  width?: number,
): string => {
  const branchSuffix = input.branch ? ` (${input.branch})` : ""
  const location = `${input.cwd}${branchSuffix}`
  const percent = input.contextPercent?.toFixed(1)
  const usage = percent === undefined ? "?" : `${percent}%`
  const capacity = formatTokens(input.contextWindow)
  const context = `ctx ${usage} of ${capacity}`
  const model = formatModel(input, " / ")

  if (width === undefined) return [location, context, model].join(SEPARATOR)

  const available = Math.max(0, width - 2 * chromeInset(width))
  const metricsWidth = visibleWidth(context) + visibleWidth(model)
  const locationBudget = available - metricsWidth - 2 * SEPARATOR.length
  const fittedLocation = fitLocation(input.cwd, branchSuffix, locationBudget)
  const slack = locationBudget - visibleWidth(fittedLocation)

  const row =
    slack < 0
      ? joinFittingGroups(
          [fittedLocation, `${usage}/${capacity}`, formatModel(input, "/")],
          available,
        )
      : distributeGroups(fittedLocation, context, model, slack)
  return alignFooterLine(row, width)
}

const formatModel = (input: FooterPresentation, separator: string): string =>
  input.thinkingLevel
    ? `${input.modelId}${separator}${input.thinkingLevel}`
    : input.modelId

const fitLocation = (
  cwd: string,
  branchSuffix: string,
  budget: number,
): string => {
  const location = `${cwd}${branchSuffix}`
  const fullWidth = visibleWidth(location)
  if (fullWidth <= budget) return location

  const leaf = cwd.split("/").at(-1)
  if (!leaf) return location

  const abbreviated = `.../${leaf}${branchSuffix}`
  return visibleWidth(abbreviated) < fullWidth ? abbreviated : location
}

const joinFittingGroups = (
  groups: readonly string[],
  available: number,
): string => {
  let row = ""
  for (const group of groups) {
    const next = row ? `${row}${SEPARATOR}${group}` : group
    if (visibleWidth(next) <= available) row = next
  }
  return row
}

const paddedSeparator = (extra: number): string =>
  " ".repeat(Math.floor(extra / 2)) +
  SEPARATOR +
  " ".repeat(Math.ceil(extra / 2))

const distributeGroups = (
  location: string,
  context: string,
  model: string,
  slack: number,
): string => {
  const firstGap = Math.floor(slack / 2)
  const secondGap = slack - firstGap
  return `${location}${paddedSeparator(firstGap)}${context}${paddedSeparator(secondGap)}${model}`
}
