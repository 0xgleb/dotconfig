import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui"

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
