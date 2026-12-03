import { Text, type Component } from "@earendil-works/pi-tui"
import type { LocalInstruction } from "./projection.ts"

const WIDGET = "local-prompt-inspection"

interface InspectionContext {
  /** Pi mode; inspection is only rendered in the local terminal. */
  readonly mode: string
  /** Local display operations, never transcript or export operations. */
  readonly ui: {
    /** Current global tool disclosure preference. */
    getToolsExpanded(): boolean
    /** Set or clear the local inspection widget. */
    setWidget(key: string, content: (() => Component) | undefined): void
  }
}

export const renderLocalPromptInspection = (
  ctx: InspectionContext,
  local: readonly LocalInstruction[],
): void => {
  if (ctx.mode !== "tui") return
  if (local.length === 0) {
    ctx.ui.setWidget(WIDGET, undefined)
    return
  }
  ctx.ui.setWidget(WIDGET, () => ({
    invalidate() {},
    render(width) {
      const expanded = ctx.ui.getToolsExpanded()
      const text = local
        .map(({ path, content }) => (expanded ? `${path}\n${content}` : path))
        .join("\n\n")
      const printable = text.replace(
        /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu,
        character =>
          `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
      )
      return new Text(printable, 0, 0).render(width)
    },
  }))
}
