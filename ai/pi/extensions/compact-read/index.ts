import type { Theme } from "@earendil-works/pi-coding-agent"
import { isAbsolute, relative } from "node:path"
import {
  createEditTool,
  createReadTool,
  getLanguageFromPath,
  highlightCode,
  type EditToolDetails,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent"
import { Text } from "@earendil-works/pi-tui"
import * as Effect from "effect/Effect"

import {
  HOST_MIGRATION_DISCLOSURE_ENV,
  HOST_MIGRATION_DRAFT_ENV,
} from "../auto-reload/host-migration.ts"
import { registerRuntimeVersion } from "../shared/runtime-version.ts"
import { executeWithContextCwd } from "./contextual-tool.ts"
import { readResultPresentation, type ReadOutput } from "./presentation.ts"
import {
  highlightFileContent,
  highlightUnifiedDiff,
  renderReadSummary,
} from "./rendering.ts"

const diffCounts = (
  diff: string,
): { readonly additions: number; readonly removals: number } =>
  diff.split("\n").reduce(
    (counts, line) => ({
      additions:
        counts.additions +
        (line.startsWith("+") && !line.startsWith("+++") ? 1 : 0),
      removals:
        counts.removals +
        (line.startsWith("-") && !line.startsWith("---") ? 1 : 0),
    }),
    { additions: 0, removals: 0 },
  )

const changeCount = (diff: string, theme: Pick<Theme, "fg">): string => {
  const counts = diffCounts(diff)
  return (
    theme.fg("toolDiffAdded", `+${counts.additions}`) +
    theme.fg("dim", " / ") +
    theme.fg("toolDiffRemoved", `-${counts.removals}`)
  )
}

const fileLabel = (
  args: { path?: string; file_path?: string } | undefined,
  cwd: string,
): string => {
  const path = args?.path ?? args?.file_path
  if (typeof path !== "string" || !path.trim()) return ""
  const local = isAbsolute(path) ? relative(cwd, path) : path
  return (
    local && local !== ".." && !local.startsWith("../") ? local : path
  ).replace(/[\x00-\x1f\x7f-\x9f]/gu, " ")
}

export default function compactRead(pi: ExtensionAPI): void {
  registerRuntimeVersion(pi, "compact-read", "2026.08.09.1")
  const originalRead = createReadTool(process.cwd())
  const originalEdit = createEditTool(process.cwd())

  const replacingHost = process.env[HOST_MIGRATION_DRAFT_ENV] !== undefined
  const toolsExpanded = process.env[HOST_MIGRATION_DISCLOSURE_ENV]
  delete process.env[HOST_MIGRATION_DISCLOSURE_ENV]
  pi.on("session_start", (event, ctx) => {
    if (event.reason === "startup" && ctx.mode === "tui") {
      ctx.ui.setToolsExpanded(replacingHost ? toolsExpanded === "1" : true)
    }
  })

  pi.registerTool({
    name: "read",
    label: "read",
    description: originalRead.description,
    parameters: originalRead.parameters,

    async execute(toolCallId, params, signal, onUpdate, ctx) {
      return executeWithContextCwd(ctx.cwd, createReadTool, [
        toolCallId,
        params,
        signal,
        onUpdate,
      ])
    },

    summarize(args, _details, theme, cwd) {
      const file = fileLabel(args, cwd)
      if (!file) return undefined
      const range = [
        args.offset ? `from ${args.offset}` : undefined,
        args.limit ? `up to ${args.limit} lines` : undefined,
      ]
        .filter(Boolean)
        .join(" · ")
      return {
        subject: theme.fg("accent", file),
        detail: range ? theme.fg("dim", range) : undefined,
      }
    },

    renderCall(args, theme, context) {
      const framed = "hostToolFrame" in context && context.hostToolFrame
      const file = fileLabel(args, context.cwd)
      if (framed) return new Text("", 0, 0)
      return new Text(
        theme.fg("toolTitle", "Read ") + theme.fg("accent", file),
        0,
        0,
      )
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      const content = result.content[0]
      const output: ReadOutput =
        content?.type === "text"
          ? { kind: "text", text: content.text }
          : content?.type === "image"
            ? { kind: "image" }
            : { kind: "missing" }
      const mode = isPartial ? "partial" : expanded ? "expanded" : "collapsed"
      const presentation = readResultPresentation(output, mode).pipe(
        Effect.match({
          onFailure: ({ message }) => theme.fg("error", message),
          onSuccess: text =>
            expanded && output.kind === "text"
              ? highlightFileContent(
                  context.args?.path ?? context.args?.file_path ?? "",
                  text,
                  getLanguageFromPath,
                  highlightCode,
                )
              : renderReadSummary(text, theme),
        }),
      )
      return new Text(Effect.runSync(presentation), 0, 0)
    },
  })

  pi.registerTool({
    name: "edit",
    label: "edit",
    description: originalEdit.description,
    parameters: originalEdit.parameters,

    async execute(toolCallId, params, signal, onUpdate, ctx) {
      return executeWithContextCwd(ctx.cwd, createEditTool, [
        toolCallId,
        params,
        signal,
        onUpdate,
      ])
    },

    summarize(args, details, theme, cwd) {
      const file = fileLabel(args, cwd)
      if (!file) return undefined
      return {
        subject: theme.fg("accent", file),
        detail: details?.diff ? changeCount(details.diff, theme) : undefined,
      }
    },

    renderCall(args, theme, context) {
      const framed = "hostToolFrame" in context && context.hostToolFrame
      if (framed) return new Text("", 0, 0)
      const file = fileLabel(args, context.cwd)
      return new Text(
        theme.fg("toolTitle", "Edit ") + theme.fg("accent", file),
        0,
        0,
      )
    },

    renderResult(result, { expanded, isPartial }, theme, context) {
      if (isPartial) return new Text(theme.fg("warning", "Editing..."), 0, 0)
      const content = result.content[0]
      if (
        context.isError ||
        (content?.type === "text" && content.text.startsWith("Error"))
      ) {
        return new Text(
          theme.fg(
            "error",
            (content?.type === "text"
              ? content.text.trim().split("\n")[0]
              : "") || "Edit failed",
          ),
          0,
          0,
        )
      }
      const details = result.details as EditToolDetails | undefined
      if (!details?.diff) return new Text(theme.fg("success", "Applied"), 0, 0)
      if (!expanded) {
        return new Text(changeCount(details.diff, theme), 0, 0)
      }
      return new Text(
        highlightUnifiedDiff(
          context.args?.path ?? context.args?.file_path ?? "",
          details.diff,
          theme,
          getLanguageFromPath,
          highlightCode,
        ),
        0,
        0,
      )
    },
  })
}
