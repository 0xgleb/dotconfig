import type { AgentToolResult } from "@earendil-works/pi-agent-core"
import {
  createBashToolDefinition,
  type BashToolDetails,
  type BashToolInput,
  type ExtensionAPI,
  type Theme,
} from "@earendil-works/pi-coding-agent"
import {
  Text,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
} from "@earendil-works/pi-tui"
import { Effect, Either } from "effect"

import { registerRuntimeVersion } from "../shared/runtime-version.ts"
import {
  nushellTableWidthPrefix,
  nushellToolPreviewLines,
  resolveNushellPath,
  resolveNushellTableWidth,
} from "./core.ts"
import {
  applyDirenvEnvironment,
  createDirenvEnvironmentLoader,
  resolveDirenvPath,
  runDirenvExportProcess,
} from "./direnv.ts"

import {
  formatCommandForDisplay,
  formatNushellPreviewAsync,
  highlightNushellPreviewAsync,
} from "./display-format.ts"
import { stripVTControlCharacters } from "node:util"
import { commandOutcome } from "./outcome.ts"
import { breakAtNushellBoundaries } from "./display-boundaries.ts"
import { verdictView } from "./verdict-view.ts"

let latestNushellTuiWidth: number | undefined

const recordExecutionWidth = (width: number): void => {
  latestNushellTuiWidth = width
}

export const nushellPromptGuidelines = [
  "The bash tool name is retained only for API compatibility; its command text is parsed directly by Nushell, not Bash.",
  "Run project commands by name, without direnv exec, nix develop or Nix store bindings. Use ^ only for shadowed externals. For another project, start a separate bash tool call with a literal cd on its own line; Pi selects one direnv environment per call.",
  "Write native Nushell commands. Put sequential statements on literal newlines instead of separating them with semicolons, and keep each line concise for the current terminal width.",
] as const

const insetCardContent = (
  body: Component,
  observeWidth?: (width: number) => void,
): Component => ({
  render: width => {
    observeWidth?.(width)
    return width < 3
      ? body.render(width)
      : body.render(width - 2).map(row => (row ? ` ${row} ` : row))
  },
  invalidate: () => body.invalidate(),
})

type PreviewHighlighter = (script: string) => string | undefined

// Replay ANSI state at authored newlines without wrapping or trimming the text.
const highlightedRows = (script: string): string[] =>
  wrapTextWithAnsi(script, Number.POSITIVE_INFINITY)

const preparePreview = (
  command: string,
  highlight: PreviewHighlighter,
  width: number,
) => {
  const display = formatCommandForDisplay(command, undefined, width)
  const broken = breakAtNushellBoundaries(display, 0)
  const colored = highlight(display)
  const coloredBroken = broken === display ? colored : highlight(broken)
  const inline = breakAtNushellBoundaries(display, 0, true)
  const coloredInline =
    inline === display || inline === broken ? undefined : highlight(inline)
  const baseLayouts = new Map<string, readonly string[]>()
  for (const [layout, script] of [
    [display, colored],
    [broken, coloredBroken],
    [inline, coloredInline],
  ] as const) {
    if (!baseLayouts.has(layout))
      baseLayouts.set(
        layout,
        script === undefined ? [] : highlightedRows(script),
      )
  }
  return {
    command,
    highlight,
    width,
    display,
    baseLayouts,
    fallback: new Map<string, readonly string[]>(),
  }
}

const preparedPreviews = new WeakMap<
  object,
  ReturnType<typeof preparePreview>
>()

let resizeQueue = Promise.resolve()
const nativePreview: PreviewHighlighter = () => undefined

export const renderNushellCall = (
  args: BashToolInput,
  theme: Pick<Theme, "fg" | "bold">,
  highlight: PreviewHighlighter = nativePreview,
  readOutcome: () => string | undefined = () => undefined,
  expanded = false,
  previewOwner?: object,
  argsComplete = true,
  resultIsPartial = true,
  onResizeReady?: () => void,
): Component => {
  const command =
    typeof args.command === "string" && args.command.length > 0
      ? args.command
      : "..."
  if (!argsComplete && resultIsPartial)
    return insetCardContent(
      {
        render: width =>
          [
            ...(width > 0 ? [theme.fg("toolTitle", "󰆍 Nushell")] : []),
            ...command
              .split("\n")
              .map(line => truncateToWidth(line, width, "…")),
          ].map(row => truncateToWidth(row, width, "…")),
        invalidate: () => undefined,
      },
      recordExecutionWidth,
    )

  let cached = previewOwner && preparedPreviews.get(previewOwner)
  let requestedWidth: number | undefined
  let resizePending = false

  return insetCardContent(
    {
      render: width => {
        requestedWidth = width
        if (
          highlight === nativePreview &&
          onResizeReady &&
          cached?.command !== command
        ) {
          cached = {
            command,
            highlight,
            width: -1,
            display: command,
            baseLayouts: new Map(),
            fallback: new Map(),
          }
        }
        if (
          cached?.command !== command ||
          cached.highlight !== highlight ||
          (cached.width !== width &&
            (cached.width < 0 ||
              command.includes("\n") ||
              cached.display.includes("\n") ||
              visibleWidth(command) > width ||
              visibleWidth(cached.display) > width ||
              visibleWidth(command) > cached.width ||
              visibleWidth(cached.display) > cached.width))
        ) {
          if (
            !onResizeReady ||
            cached?.command !== command ||
            cached.highlight !== highlight
          ) {
            cached = preparePreview(command, highlight, width)
            if (previewOwner) preparedPreviews.set(previewOwner, cached)
          } else if (!resizePending) {
            resizePending = true
            resizeQueue = resizeQueue
              .then(async () => {
                const target = requestedWidth
                if (target === undefined || target === cached?.width) return
                const display = await formatNushellPreviewAsync(command, target)
                if (target !== requestedWidth) return
                const layout = breakAtNushellBoundaries(display, target)
                const styled =
                  highlight === nativePreview
                    ? await highlightNushellPreviewAsync(layout)
                    : highlight(layout)
                if (target !== requestedWidth) return
                cached = {
                  command,
                  highlight,
                  width: target,
                  display,
                  baseLayouts: new Map([
                    [
                      layout,
                      styled === undefined ? [] : highlightedRows(styled),
                    ],
                  ]),
                  fallback: new Map(),
                }
                if (previewOwner) preparedPreviews.set(previewOwner, cached)
              })
              .catch(() => undefined)
              .then(() => {
                resizePending = false
                onResizeReady()
              })
          }
        }
        const { display, baseLayouts, fallback } = cached
        const layout = breakAtNushellBoundaries(display, width)
        let colors = baseLayouts.get(layout) ?? fallback.get(layout)
        if (
          colors === undefined &&
          !(onResizeReady && cached.width !== width)
        ) {
          const colored = highlight(layout)
          colors = colored === undefined ? [] : highlightedRows(colored)
          fallback.clear()
          fallback.set(layout, colors)
        }
        const coloredRows = colors ?? []
        const literalIndent = new Map<number, string>()
        const lines = layout.split("\n")
        for (const match of layout.matchAll(
          /^( *)\^?expect +(?:[^\S\n]*-\w+ +)*-c +'[^']*\n[^']*'/gmu,
        )) {
          const first = layout.slice(0, match.index).split("\n").length - 1
          const indent = `${match[1]}  `
          for (
            let row = first + 1;
            row < first + match[0].split("\n").length;
            row++
          ) {
            if (lines[row]) literalIndent.set(row, indent)
          }
        }
        const preview = nushellToolPreviewLines(
          display,
          args.timeout,
          width,
          wrapTextWithAnsi,
          (line, index) => {
            const indent = literalIndent.get(index)
            const styled = coloredRows[index]
            const colored =
              styled !== undefined && stripVTControlCharacters(styled) === line
                ? styled
                : undefined
            if (
              indent !== undefined &&
              /^ *spawn(?: +[\w./:$(),-]+)+$/u.test(line) &&
              visibleWidth(indent + line) > width
            ) {
              const sourceStyle = colored?.match(/^(?:\u001b\[[\d;]*m)+/u)?.[0]
              const [head, ...args] = line.trimStart().split(/ +/u)
              const nested =
                indent + line.slice(0, line.length - line.trimStart().length)
              return [
                `${nested}${head}`,
                ...args.map(arg => `${nested}  ${arg}`),
              ]
                .map(row => {
                  return sourceStyle
                    ? `${sourceStyle}${row}\u001b[39m`
                    : theme.fg("toolOutput", row)
                })
                .join("\n")
            }
            if (indent !== undefined && visibleWidth(indent + line) > width) {
              // Only split complete, flat pattern/action pairs; leave other Tcl opaque.
              const handlers =
                /^( *)expect \{((?: +[\w-]+ +\{[\w ;.-]*\})+) *\}$/u.exec(line)
              if (handlers) {
                const nested = indent + handlers[1]
                const pairs =
                  handlers[2]?.match(/[\w-]+ +\{[\w ;.-]*\}/gu) ?? []
                const color = colored?.match(/^(?:\u001b\[[\d;]*m)+/u)?.[0]
                return [
                  `${nested}expect {`,
                  ...pairs.map(pair => `${nested}  ${pair}`),
                  `${nested}}`,
                ]
                  .map(row =>
                    color
                      ? `${color}${row}\u001b[39m`
                      : theme.fg("toolOutput", row),
                  )
                  .join("\n")
              }
              const conditional =
                /^( *if \{!?\[[\w ,().]+\]) (\|\| \$[\w(),]+ (?:eq|ne) "[^"\\]*"\}) (\{[\w ]+\})$/u.exec(
                  line,
                )
              if (conditional) {
                const [, head, condition, body] = conditional
                const continuation =
                  indent + (line.match(/^ */u)?.[0] ?? "") + "  "
                const color = colored?.match(/^(?:\u001b\[[\d;]*m)+/u)?.[0]
                return [
                  indent + head,
                  continuation + condition,
                  continuation + body,
                ]
                  .map(row =>
                    color
                      ? `${color}${row}\u001b[39m`
                      : theme.fg("toolOutput", row),
                  )
                  .join("\n")
              }
            }
            return (indent ?? "") + (colored ?? theme.fg("toolOutput", line))
          },
          expanded,
        )
        const outcome = readOutcome()
        const title = theme.fg("toolTitle", theme.bold(preview.header))
        const gap = outcome
          ? width - visibleWidth(title) - visibleWidth(outcome)
          : 0
        return [
          outcome && gap >= 2 ? `${title}${" ".repeat(gap)}${outcome}` : title,
          "",
          ...preview.commandLines.map(line =>
            line.replace(
              /\u001b\[(?:0|)m/gu,
              "\u001b[22;23;24;25;27;28;29;39m",
            ),
          ),
          ...(preview.timeoutLines.length > 0 ? [""] : []),
          ...preview.timeoutLines.map(line => theme.fg("muted", line)),
          ...(preview.timeoutLines.length > 0 ? [""] : []),
        ]
      },
      invalidate: () => undefined,
    },
    recordExecutionWidth,
  )
}

export default function nushellDefault(pi: ExtensionAPI): void {
  registerRuntimeVersion(pi, "nushell-default", "2026.09.04.1")
  const shellPathResult = Effect.runSync(
    Effect.either(resolveNushellPath(process.env.HOME)),
  )
  if (Either.isLeft(shellPathResult)) {
    process.stderr.write(`[nushell-default] ${shellPathResult.left.message}\n`)
    return
  }
  const shellPath = shellPathResult.right
  const direnvPathResult = Effect.runSync(
    Effect.either(resolveDirenvPath(process.env.HOME)),
  )
  if (Either.isLeft(direnvPathResult)) {
    process.stderr.write(`[nushell-default] ${direnvPathResult.left.message}\n`)
    return
  }
  const direnvLoader = createDirenvEnvironmentLoader({
    direnvPath: direnvPathResult.right,
    runExport: runDirenvExportProcess,
  })
  const definition = createBashToolDefinition(process.cwd(), { shellPath })

  const outcomes = new WeakMap<object, string>()
  pi.registerTool({
    ...definition,
    description:
      "Execute a Nushell command in the current working directory. Returns stdout and stderr. Output is truncated to 2000 lines or 50KB (whichever is hit first).",
    promptSnippet:
      "Execute native Nushell commands in the current working directory",
    promptGuidelines: [
      ...(definition.promptGuidelines ?? []),
      ...nushellPromptGuidelines,
    ],

    async execute(
      toolCallId,
      params,
      signal,
      onUpdate,
      ctx,
    ): Promise<
      AgentToolResult<
        | BashToolDetails
        | { outcome: "cancelled" | "environment-error" }
        | undefined
      >
    > {
      await new Promise<void>(resolve => setImmediate(resolve))
      const tableWidth = resolveNushellTableWidth(
        latestNushellTuiWidth,
        process.stdout.columns,
        process.stderr.columns,
      )
      const environment = await direnvLoader.load(
        { command: params.command, cwd: ctx.cwd, env: process.env },
        signal,
      )
      if (!environment.ok)
        return {
          content: [
            {
              type: "text" as const,
              text: signal?.aborted ? "Command aborted" : environment.reason,
            },
          ],
          isError: true,
          details: {
            outcome: signal?.aborted ? "cancelled" : "environment-error",
          },
        }
      const exported = environment.exported
      return createBashToolDefinition(ctx.cwd, {
        shellPath,
        commandPrefix: nushellTableWidthPrefix(tableWidth),
        ...(exported
          ? {
              spawnHook: context => applyDirenvEnvironment(context, exported),
            }
          : {}),
      }).execute(toolCallId, params, signal, onUpdate, ctx)
    },

    renderCall: (args, theme, context) =>
      renderNushellCall(
        args,
        theme,
        undefined,
        () => outcomes.get(context.state),
        context.expanded,
        context.state,
        context.argsComplete,
        context.isPartial,
        context.invalidate,
      ),
    renderResult(result, options, theme, context) {
      const details = result.details
      const nativeDetails =
        details && typeof details === "object" && "outcome" in details
          ? undefined
          : details
      const renderNative = () =>
        insetCardContent(
          definition.renderResult?.(
            { ...result, details: nativeDetails },
            options,
            theme,
            {
              ...context,
              lastComponent: undefined,
            },
          ) ?? new Text("", 0, 0),
        )
      if (options.isPartial) return renderNative()
      const first = result.content[0]
      const outcome = commandOutcome(
        context.isError,
        first?.type === "text" ? first.text : "",
        context.executionStarted,
        result.details,
        "durationMs" in context && typeof context.durationMs === "number"
          ? context.durationMs
          : undefined,
      )
      const icon =
        outcome.icon === "▲"
          ? theme.fg("warning", "󰀪")
          : outcome.icon === ""
            ? theme.fg("muted", outcome.icon)
            : outcome.icon
      outcomes.set(context.state, icon)
      if (outcome.refusal) {
        const text = options.expanded
          ? outcome.explanation
          : (outcome.summary ?? outcome.explanation)
        return insetCardContent(verdictView(undefined, text))
      }
      return renderNative()
    },
  })
}
