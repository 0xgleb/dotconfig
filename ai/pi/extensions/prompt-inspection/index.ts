import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { Text } from "@earendil-works/pi-tui"
import {
  includedAddenda,
  includedInstructions,
  type LocalInstruction,
} from "./projection.ts"

const WIDGET = "local-prompt-inspection"

export const renderLocalPromptInspection = (
  ctx: Pick<ExtensionContext, "mode" | "ui">,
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
        character => JSON.stringify(character).slice(1, -1),
      )
      return new Text(printable, 0, 0).render(width)
    },
  }))
}

export const installLocalPromptInspection = (
  pi: Pick<ExtensionAPI, "on">,
  admitted: ReadonlySet<string>,
  localAddendum?: LocalInstruction | readonly LocalInstruction[],
): void => {
  const localAddenda: readonly LocalInstruction[] = !localAddendum
    ? []
    : "content" in localAddendum
      ? [localAddendum]
      : localAddendum
  let sources: readonly LocalInstruction[] = []

  pi.on("before_agent_start", event => {
    sources = event.systemPromptOptions.contextFiles.map(
      ({ path, content }) => ({
        path,
        content,
      }),
    )
  })

  pi.on("context_with_system", (event, ctx) => {
    if (ctx.mode !== "tui") return
    let projectContext: string | undefined
    let addendum: string | undefined
    for (const message of event.messages) {
      if (message.role !== "system") continue
      if (message.content) {
        projectContext = undefined
        addendum = undefined
      }
      if (message.sections?.addendum !== undefined)
        addendum = message.sections.addendum ?? undefined
      const section = message.sections?.project_context
      if (section !== undefined) projectContext = section ?? undefined
    }
    const files = includedInstructions(sources, admitted, projectContext)
    const addenda = includedAddenda(localAddenda, addendum)
    renderLocalPromptInspection(ctx, [...addenda, ...files])
  })

  pi.on("session_shutdown", (_event, ctx) => {
    sources = []
    if (ctx.mode === "tui") ctx.ui.setWidget(WIDGET, undefined)
  })
}
