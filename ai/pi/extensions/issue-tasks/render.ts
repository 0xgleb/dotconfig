import type { Theme, ToolRenderers } from "@earendil-works/pi-coding-agent"
import {
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
  type Component,
} from "@earendil-works/pi-tui"
import { Either, Schema } from "effect"
import {
  decodeIssueReference,
  issueKey,
  type IssueReference,
} from "./identity.ts"
import {
  TaskIdSchema,
  StatusSchema,
  RevisionSchema,
  MutationBatchIdSchema,
} from "./model.ts"
import type { TaskToolDetails } from "./tool.ts"
import { GitHubUserSchema } from "./github-user.ts"
import {
  GitHubInProgressTargetSchema,
  GitHubIssueNodeIdSchema,
  ProjectItemIdSchema,
} from "./github-project-read.ts"

const MAX_COMPACT_ROWS = 3
const MAX_EXPANDED_PREVIEW_ROWS = 4
const INTENT_LABEL_WIDTH = 13

const padEndVisible = (text: string, width: number): string => {
  const pad = Math.max(0, width - visibleWidth(text))
  return `${text}${" ".repeat(pad)}`
}

const formatClockHms = (startedAt: unknown): string | undefined => {
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt))
    return undefined
  const date = new Date(startedAt)
  if (Number.isNaN(date.getTime())) return undefined
  const two = (n: number) => String(n).padStart(2, "0")
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

const formatDurationShort = (durationMs: unknown): string | undefined => {
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs < 0
  )
    return undefined
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`
  if (durationMs < 60_000) return `${(durationMs / 1_000).toFixed(1)}s`
  const minutes = Math.floor(durationMs / 60_000)
  const seconds = Math.round((durationMs % 60_000) / 1_000)
  return `${minutes}m${String(seconds).padStart(2, "0")}s`
}

const formatTimingRight = (
  context: unknown,
  includeDuration: boolean,
): string | undefined => {
  const ctx = record(context)
  const duration = includeDuration
    ? formatDurationShort(ctx?.durationMs)
    : undefined
  const clock = formatClockHms(ctx?.startedAt)
  const parts = [duration, clock].filter((v): v is string => v !== undefined)
  return parts.length > 0 ? parts.join(" · ") : undefined
}

const renderClosedCard = (
  theme: Theme,
  width: number,
  headerLeft: string,
  bodyLines: readonly string[],
  timing?: string,
): string[] => {
  const safeWidth = Math.max(width, 16)
  const innerWidth = Math.max(safeWidth - 6, 4)
  const border = (value: string) => theme.fg("muted", value)

  const leftCorner = border("╭─ ")
  const rightCorner = border("─╮")
  const sepSpace = border(" ")
  const rightPart = timing ? ` ${theme.fg("muted", timing)} ` : ""
  const rightWidth = visibleWidth(rightPart)
  const fixedTopWidth =
    visibleWidth(leftCorner) +
    visibleWidth(sepSpace) +
    visibleWidth(rightCorner)
  const leftBudget = Math.max(4, safeWidth - fixedTopWidth - 1 - rightWidth)
  const clippedLeft = truncateToWidth(headerLeft, leftBudget, "...")
  const fillCount = Math.max(
    1,
    safeWidth - fixedTopWidth - visibleWidth(clippedLeft) - rightWidth,
  )
  const topBorder =
    leftCorner +
    clippedLeft +
    sepSpace +
    border("─".repeat(fillCount)) +
    rightPart +
    rightCorner
  const normalizedTop =
    visibleWidth(topBorder) <= safeWidth
      ? topBorder
      : truncateToWidth(topBorder, safeWidth - visibleWidth(border("╮")), "") +
        border("╮")

  const side = border("│")
  const sideWidth = visibleWidth(side)
  const boxInner = Math.max(0, safeWidth - sideWidth * 2)
  const bodyWidth = Math.max(boxInner - 4, 4)
  const blankRow = `${side}${" ".repeat(boxInner)}${side}`
  const rows = (bodyLines.length > 0 ? bodyLines : [""]).map(line => {
    const clamped = clampLine(line, bodyWidth)
    return `${side}  ${padEndVisible(clamped, bodyWidth)}  ${side}`
  })
  const bottomBorder = border(
    `╰${"─".repeat(Math.max(0, safeWidth - visibleWidth(border("╰╯"))))}╯`,
  )

  return [normalizedTop, blankRow, ...rows, blankRow, bottomBorder]
}

const IssueSchema = Schema.declare<IssueReference>(
  (input): input is IssueReference => {
    const decoded = decodeIssueReference(input)
    return (
      Either.isRight(decoded) &&
      record(input)?.repository === decoded.right.repository
    )
  },
)
const TaskSchema = Schema.Struct({
  id: TaskIdSchema,
  text: Schema.String,
  status: StatusSchema,
})
const PageSchema = Schema.Struct({
  issue: IssueSchema,
  revision: RevisionSchema,
  tasks: Schema.Array(TaskSchema),
  next: Schema.NullOr(TaskIdSchema),
})
const SelectionSchema = Schema.Struct({
  selection: Schema.Union(
    Schema.Struct({ kind: Schema.Literal("none") }),
    Schema.Struct({ kind: Schema.Literal("selected"), issue: IssueSchema }),
  ),
  selected: Schema.NullOr(
    Schema.Struct({
      issue: IssueSchema,
      itemId: ProjectItemIdSchema,
      issueNodeId: GitHubIssueNodeIdSchema,
    }),
  ),
  viewer: GitHubUserSchema,
  inProgress: GitHubInProgressTargetSchema,
})
const TargetSchema = Schema.Struct({
  issue: IssueSchema,
  issueNodeId: GitHubIssueNodeIdSchema,
  itemId: ProjectItemIdSchema,
  viewer: GitHubUserSchema,
  inProgress: GitHubInProgressTargetSchema,
})
const ReadbackSchema = Schema.Struct({
  viewer: GitHubUserSchema,
  issue: IssueSchema,
  issueNodeId: GitHubIssueNodeIdSchema,
  itemId: ProjectItemIdSchema,
  projectId: Schema.String,
  state: Schema.Literal("open", "closed"),
  archived: Schema.Boolean,
  assignees: Schema.Array(GitHubUserSchema),
  status: Schema.NullOr(
    Schema.Struct({ fieldId: Schema.String, optionId: Schema.String }),
  ),
})
const TraceSchema = Schema.Struct({
  target: TargetSchema,
  assignment: Schema.Literal(
    "not_started",
    "not_needed",
    "acknowledged",
    "possible",
  ),
  status: Schema.Literal(
    "not_started",
    "not_needed",
    "acknowledged",
    "possible",
  ),
})
const ReceiptSchema = Schema.Union(
  Schema.Struct({
    kind: Schema.Literal("verified"),
    trace: TraceSchema,
    observed: ReadbackSchema,
    verification: Schema.Literal("observed_not_exclusive"),
  }),
  Schema.Struct({
    kind: Schema.Literal("partial"),
    trace: TraceSchema,
    observed: ReadbackSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("unknown"),
    trace: TraceSchema,
    observed: Schema.NullOr(ReadbackSchema),
  }),
)
const NextSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("none"), observation: SelectionSchema }),
  Schema.Struct({
    kind: Schema.Literal("review"),
    observation: SelectionSchema,
    observed: ReadbackSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("pickup"),
    observation: SelectionSchema,
    receipt: ReceiptSchema,
  }),
).pipe(
  Schema.filter(next => {
    const observation = next.observation
    const selected = observation.selected
    if (next.kind === "none")
      return selected === null && observation.selection.kind === "none"
    if (
      selected === null ||
      observation.selection.kind !== "selected" ||
      issueKey(selected.issue) !== issueKey(observation.selection.issue)
    )
      return false
    if (next.kind === "review")
      return (
        issueKey(selected.issue) === issueKey(next.observed.issue) &&
        selected.itemId === next.observed.itemId &&
        selected.issueNodeId === next.observed.issueNodeId
      )
    const { target } = next.receipt.trace
    if (
      issueKey(selected.issue) !== issueKey(target.issue) ||
      selected.itemId !== target.itemId ||
      selected.issueNodeId !== target.issueNodeId ||
      observation.viewer.id !== target.viewer.id ||
      observation.viewer.login !== target.viewer.login ||
      observation.inProgress.projectId !== target.inProgress.projectId ||
      observation.inProgress.fieldId !== target.inProgress.fieldId ||
      observation.inProgress.optionId !== target.inProgress.optionId
    )
      return false
    if (next.receipt.kind !== "verified") return true
    const observed = next.receipt.observed
    return (
      issueKey(observed.issue) === issueKey(target.issue) &&
      observed.issueNodeId === target.issueNodeId &&
      observed.itemId === target.itemId &&
      observed.projectId === target.inProgress.projectId &&
      observed.viewer.id === target.viewer.id &&
      observed.viewer.login === target.viewer.login &&
      observed.state === "open" &&
      !observed.archived &&
      observed.assignees.length > 0 &&
      observed.assignees.every(user => user.id === target.viewer.id) &&
      observed.status?.fieldId === target.inProgress.fieldId &&
      observed.status.optionId === target.inProgress.optionId
    )
  }),
)
export const decodeTaskNextResult = Schema.decodeUnknownEither(NextSchema)

const PlacementSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("linked"), issue: IssueSchema }),
  Schema.Struct({ kind: Schema.Literal("unknown"), issue: IssueSchema }),
  Schema.Struct({
    kind: Schema.Literal("failed", "not_attempted"),
    issue: IssueSchema,
    reason: Schema.String,
  }),
)
const ChangedFieldSchema = Schema.Literal(
  // Older receipts recorded blocker edits separately from status changes.
  "blocker",
  "text",
  "dependsOn",
  "status",
  "issue",
)
const ChangedTaskSchema = Schema.Struct({
  issue: IssueSchema,
  id: TaskIdSchema,
  revision: RevisionSchema,
  fields: Schema.Array(ChangedFieldSchema),
})
const CreatedTaskSchema = Schema.Struct({
  issue: IssueSchema,
  key: Schema.String,
  id: TaskIdSchema,
})
const InvocationSchema = Schema.Struct({
  toolCallId: Schema.String,
  sessionId: Schema.String,
})
const OutcomeSchema = Schema.Union(
  Schema.Struct({ kind: Schema.Literal("page"), page: PageSchema }),
  Schema.Struct({
    kind: Schema.Literal("pages"),
    pages: Schema.Array(
      Schema.Struct({ issue: IssueSchema, page: Schema.NullOr(PageSchema) }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("task"),
    detail: Schema.Struct({
      issue: IssueSchema,
      revision: Schema.optional(RevisionSchema),
      task: TaskSchema,
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("issue_detail"),
    view: Schema.Struct({
      issue: IssueSchema,
      detail: Schema.NullOr(Schema.Struct({ title: Schema.String })),
      tasks: Schema.NullOr(PageSchema),
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("issue_list"),
    view: Schema.Struct({
      repository: Schema.String,
      issues: Schema.Array(
        Schema.Struct({
          metadata: Schema.Struct({ issue: IssueSchema, title: Schema.String }),
          tasks: Schema.NullOr(PageSchema),
        }),
      ),
      pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
    }),
  }),
  Schema.Struct({ kind: Schema.Literal("missing_issue"), issue: IssueSchema }),
  Schema.Struct({
    kind: Schema.Literal("missing_task"),
    target: Schema.Struct({ issue: IssueSchema, id: TaskIdSchema }),
  }),
  Schema.Struct({
    kind: Schema.Literal("saved"),
    result: Schema.Struct({
      batchId: Schema.optional(MutationBatchIdSchema),
      changed: Schema.Array(ChangedTaskSchema),
      created: Schema.Array(CreatedTaskSchema),
      receipt: Schema.Literal("committed", "replayed", "recovered"),
      issues: Schema.Array(
        Schema.Struct({ issue: IssueSchema, revision: RevisionSchema }),
      ),
      eventCount: Schema.optional(Schema.Number),
    }),
    projectPlacement: Schema.optional(Schema.Array(PlacementSchema)),
    projectPlacementFailure: Schema.optional(
      Schema.Literal("interrupted", "unavailable", "inconsistent_readback"),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    code: Schema.String,
    message: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("unknown"),
    batchId: Schema.optional(MutationBatchIdSchema),
    requestId: Schema.optional(Schema.String),
    message: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("unconfirmed"),
    invocation: Schema.optional(InvocationSchema),
    stop: Schema.Literal("interrupted", "execution_defect"),
    message: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("interrupted") }),
  Schema.Struct({
    kind: Schema.Literal("next_progress"),
    progress: Schema.Struct({ stage: Schema.String, reads: Schema.Number }),
  }),
  Schema.Struct({
    kind: Schema.Literal("issue_next"),
    result: NextSchema,
  }),
)
const DetailsSchema = Schema.Struct({
  outcome: OutcomeSchema,
  output: Schema.Literal("complete", "unavailable"),
  invocation: Schema.optional(InvocationSchema),
  displayTasks: Schema.optional(
    Schema.Array(Schema.Struct({ issue: IssueSchema, task: TaskSchema })),
  ),
})

type DecodedTask = typeof TaskSchema.Type
type DecodedPage = typeof PageSchema.Type
type DecodedOutcome = typeof OutcomeSchema.Type
// The replay projection can accept older shapes, but must cover every live result.
type RenderProjection<Projection, _Live extends Projection> = Projection

type DecodedDetails = RenderProjection<
  typeof DetailsSchema.Type,
  TaskToolDetails
>
type SavedOutcome = Extract<DecodedOutcome, { readonly kind: "saved" }>

interface TaskCardState {
  suppressCall?: boolean
}

const safeText = (text: string): string =>
  text.replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )

const label = (text: string): string =>
  safeText(text).replace(/\s+/gu, " ").trim()

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const record = (
  value: unknown,
): Readonly<Record<string, unknown>> | undefined =>
  isRecord(value) ? value : undefined

const cardState = (context: unknown): TaskCardState | undefined => {
  const state = record(context)?.state
  return isRecord(state) ? (state as TaskCardState) : undefined
}

const clampLine = (line: string, width: number): string => {
  const maxWidth = Math.max(1, width)
  return visibleWidth(line) <= maxWidth
    ? line
    : truncateToWidth(line, maxWidth, "…").replace(/\x1b\[0m/gu, "\x1b[39m")
}

const wrapBlock = (text: string, width: number): string[] => {
  const maxWidth = Math.max(1, width)
  const out: string[] = []
  for (const raw of text.split("\n")) {
    const wrapped = wrapTextWithAnsi(raw, maxWidth)
    if (wrapped.length === 0) out.push("")
    else for (const line of wrapped) out.push(clampLine(line, maxWidth))
  }
  return out
}

const createComponent = (renderFn: (width: number) => string[]): Component => {
  let cachedWidth: number | undefined
  let cachedLines: string[] | undefined
  return {
    render(width: number): string[] {
      const safeWidth = Math.max(1, width)
      if (cachedWidth === safeWidth && cachedLines !== undefined)
        return cachedLines
      const lines = renderFn(safeWidth)
      cachedWidth = safeWidth
      cachedLines = lines
      return lines
    },
    invalidate(): void {
      cachedWidth = undefined
      cachedLines = undefined
    },
  }
}

const issueLabel = (value: unknown): string => {
  const issue = record(value)
  return typeof issue?.repository === "string" &&
    typeof issue.number === "number"
    ? `${label(issue.repository)}#${issue.number}`
    : "issue not yet specified"
}

const operationLabel = (value: unknown): string => {
  const operation = record(value)
  if (typeof operation?.op !== "string") return "incomplete operation"
  const target = record(operation.target)
  const task = record(target?.task)
  const name =
    typeof operation.text === "string"
      ? label(operation.text)
      : typeof task?.id === "string"
        ? `task ${task.id.slice(0, 8)}`
        : typeof task?.key === "string"
          ? task.key
          : "task"
  if (operation.op === "status" && !Schema.is(StatusSchema)(operation.status))
    return `status · incomplete operation · ${issueLabel(target?.issue)}`
  const change =
    operation.op === "status"
      ? typeof operation.status === "string"
        ? ` → ${operation.status}`
        : " → blocked"
      : ""
  return `${label(operation.op)} ${name}${change} · ${issueLabel(operation.issue ?? target?.issue)}`
}

const renderHeader = (
  theme: Theme,
  summary: string,
  summaryColor:
    "toolTitle" | "muted" | "success" | "warning" | "error" = "toolTitle",
  suffix?: string,
): string => {
  const base =
    `${theme.fg("toolTitle", "Tasks")}` +
    `${theme.fg("muted", " · ")}` +
    `${theme.fg(summaryColor, summary)}`
  return suffix === undefined
    ? base
    : `${base}${theme.fg("muted", ` · ${suffix}`)}`
}

const callActionTitle = (args: unknown, theme: Theme): string => {
  const input = record(args)
  const action = typeof input?.action === "string" ? input.action : undefined
  if (action === "apply") return theme.fg("accent", "⠹ Updating tasks")
  if (action === "next") return theme.fg("accent", "⠹ Selecting issue")
  if (action === "listIssues") return theme.fg("accent", "⠹ Listing issues")
  if (
    action === "read" ||
    action === "readMany" ||
    action === "get" ||
    action === "getIssue"
  )
    return theme.fg("accent", "⠹ Reading tasks")
  return theme.fg("accent", "⠹ Receiving task arguments")
}

const previewOpIntent = (op: Record<string, unknown>): string => {
  if (op.op === "add") return "Add"
  if (op.op === "edit") return "Edit"
  if (op.op === "transfer") return "Transfer"
  if (op.op === "status") {
    if (!Schema.is(StatusSchema)(op.status)) return "Invalid status"
    if (op.status === "done") return "Mark done"
    if (op.status === "doing") return "Mark doing"
    if (op.status === "todo") return "Mark todo"
    if (op.status === "cancelled") return "Cancel"
    return "Block"
  }
  return "Update"
}

const renderApplyPreviewBody = (
  input: Record<string, unknown>,
  theme: Theme,
  expanded: boolean,
  argsComplete: boolean,
  width: number,
): string[] => {
  if (!argsComplete || !Array.isArray(input.operations)) {
    return [clampLine(theme.fg("muted", "Preparing task batch..."), width)]
  }
  const fallbackIssue = Array.isArray(input.issues)
    ? input.issues[0]
    : undefined
  const groups = new Map<string, Record<string, unknown>[]>()
  for (const rawOp of input.operations) {
    const op = record(rawOp) ?? {}
    const target = record(op.target)
    const key = issueLabel(op.issue ?? target?.issue ?? fallbackIssue)
    const list = groups.get(key) ?? []
    list.push(op)
    groups.set(key, list)
  }
  if (groups.size === 0) {
    return [clampLine(theme.fg("muted", "No operations specified"), width)]
  }

  const lines: string[] = []
  const entries = [...groups.entries()]
  if (!expanded) {
    for (const [target, ops] of entries.slice(0, MAX_COMPACT_ROWS)) {
      const count = ops.length
      const suffix = ` · ${count} ${count === 1 ? "operation" : "operations"}`
      const hasInvalidStatus = ops.some(
        op => op.op === "status" && !Schema.is(StatusSchema)(op.status),
      )
      const note = hasInvalidStatus ? " · incomplete operation" : ""
      lines.push(
        clampLine(
          theme.fg("toolOutput", target) +
            theme.fg("muted", suffix) +
            (note ? theme.fg("warning", note) : ""),
          width,
        ),
      )
    }
    if (entries.length > MAX_COMPACT_ROWS) {
      const remaining = entries.length - MAX_COMPACT_ROWS
      lines.push(
        clampLine(
          theme.fg(
            "muted",
            `+${remaining} more ${remaining === 1 ? "issue" : "issues"}`,
          ),
          width,
        ),
      )
    }
    return lines
  }

  for (const [groupIndex, [target, ops]] of entries.entries()) {
    if (groupIndex > 0) lines.push("")
    lines.push(clampLine(theme.fg("toolOutput", target), width))
    lines.push("")

    interface PreviewEntry {
      readonly intent: string
      readonly detail: string
      readonly opCount: number
      readonly warning?: true
    }
    const namedEntries: PreviewEntry[] = []
    const aggregateCounts = new Map<string, { count: number; warning?: true }>()
    for (const op of ops) {
      const intent = previewOpIntent(op)
      const isInvalidStatus =
        op.op === "status" && !Schema.is(StatusSchema)(op.status)
      if (
        (op.op === "add" || op.op === "edit") &&
        typeof op.text === "string" &&
        op.text.trim().length > 0
      ) {
        namedEntries.push({ intent, detail: label(op.text), opCount: 1 })
      } else {
        const current = aggregateCounts.get(intent) ?? { count: 0 }
        current.count += 1
        if (isInvalidStatus) current.warning = true
        aggregateCounts.set(intent, current)
      }
    }
    const detailEntries: PreviewEntry[] = [
      ...namedEntries,
      ...[...aggregateCounts.entries()].map(([intent, info]) => ({
        intent,
        detail: info.warning
          ? `incomplete operation (${info.count})`
          : `${info.count} ${info.count === 1 ? "task" : "tasks"}`,
        opCount: info.count,
        ...(info.warning ? { warning: true as const } : {}),
      })),
    ]

    const visible = detailEntries.slice(0, MAX_EXPANDED_PREVIEW_ROWS)
    const hiddenOps = detailEntries
      .slice(MAX_EXPANDED_PREVIEW_ROWS)
      .reduce((sum, entry) => sum + entry.opCount, 0)
    for (const entry of visible) {
      const col = padEndVisible(
        theme.fg(entry.warning ? "warning" : "muted", entry.intent),
        INTENT_LABEL_WIDTH,
      )
      const text = entry.warning
        ? theme.fg("warning", entry.detail)
        : theme.fg("toolOutput", entry.detail)
      lines.push(clampLine(`${col}${text}`, width))
    }
    if (hiddenOps > 0) {
      lines.push(
        clampLine(
          `${" ".repeat(INTENT_LABEL_WIDTH)}${theme.fg("muted", `+${hiddenOps} more ${hiddenOps === 1 ? "operation" : "operations"}`)}`,
          width,
        ),
      )
    }
  }
  return lines
}

const renderCallLines = (
  args: unknown,
  theme: Theme,
  width: number,
  expanded = false,
  argsComplete = true,
): string[] => {
  const input = record(args)
  if (typeof input?.action !== "string") {
    return [clampLine(theme.fg("muted", "Preparing task call..."), width)]
  }
  const query = record(input.query)
  if (input.action === "apply") {
    return renderApplyPreviewBody(input, theme, expanded, argsComplete, width)
  }
  if (input.action === "next") {
    const mode = label(
      typeof query?.mode === "string" ? query.mode : "implementation",
    )
    const repo = label(
      typeof query?.repository === "string"
        ? query.repository
        : "repository not yet specified",
    )
    return [
      clampLine(
        `${theme.fg("toolOutput", repo)}${theme.fg("muted", ` · ${mode}`)}`,
        width,
      ),
    ]
  }
  if (input.action === "listIssues") {
    const repo = label(
      typeof query?.repository === "string"
        ? query.repository
        : "repository not yet specified",
    )
    return [clampLine(theme.fg("toolOutput", repo), width)]
  }
  if (input.action === "readMany") {
    const count = Array.isArray(input.queries)
      ? input.queries.length
      : "pending"
    return [clampLine(theme.fg("toolOutput", `${count} issue pages`), width)]
  }
  return [
    clampLine(
      `${theme.fg("toolOutput", issueLabel(input.issue ?? query?.issue))}${theme.fg("muted", ` · ${label(input.action)}`)}`,
      width,
    ),
  ]
}

const formatBlockedCompactLine = (
  theme: Theme,
  symbol: string,
  title: string,
  reason: string,
  width: number,
): { readonly line: string; readonly truncatedBlocker: boolean } => {
  const cleanTitle = label(title)
  const cleanReason = label(reason)
  const prefix = `${theme.fg("warning", symbol)} `
  const blockerSep = " · blocked: "
  const fullPlain = `${symbol} ${cleanTitle}${blockerSep}${cleanReason}`
  if (visibleWidth(fullPlain) <= width) {
    return {
      line:
        prefix +
        theme.fg("toolOutput", cleanTitle) +
        theme.fg("warning", `${blockerSep}${cleanReason}`),
      truncatedBlocker: false,
    }
  }
  const fixedWidth = visibleWidth(`${symbol} `) + visibleWidth(blockerSep)
  if (width >= fixedWidth + 12) {
    const available = width - fixedWidth
    const titleBudget = Math.max(6, Math.floor(available * 0.55))
    const shownTitle =
      visibleWidth(cleanTitle) <= titleBudget
        ? cleanTitle
        : clampLine(cleanTitle, titleBudget)
    const reasonBudget = Math.max(4, available - visibleWidth(shownTitle))
    const shownReason =
      visibleWidth(cleanReason) <= reasonBudget
        ? cleanReason
        : clampLine(cleanReason, reasonBudget)
    return {
      line: clampLine(
        prefix +
          theme.fg("toolOutput", shownTitle) +
          theme.fg("warning", `${blockerSep}${shownReason}`),
        width,
      ),
      truncatedBlocker: shownReason !== cleanReason,
    }
  }
  return {
    line: clampLine(
      prefix +
        theme.fg("toolOutput", cleanTitle) +
        theme.fg("warning", `${blockerSep}${cleanReason}`),
      width,
    ),
    truncatedBlocker: true,
  }
}

const formatTaskCompactLine = (
  task: DecodedTask,
  theme: Theme,
  width: number,
): { readonly line: string; readonly truncatedBlocker: boolean } => {
  if (typeof task.status !== "string") {
    return formatBlockedCompactLine(
      theme,
      "!",
      task.text,
      task.status.reason,
      width,
    )
  }
  const cleanTitle = label(task.text)
  switch (task.status) {
    case "doing":
      return {
        line: clampLine(
          `${theme.fg("accent", "●")} ${theme.fg("toolOutput", cleanTitle)}`,
          width,
        ),
        truncatedBlocker: false,
      }
    case "todo":
      return {
        line: clampLine(
          `${theme.fg("muted", "○")} ${theme.fg("toolOutput", cleanTitle)}`,
          width,
        ),
        truncatedBlocker: false,
      }
    case "done":
      return {
        line: clampLine(
          `${theme.fg("success", "✓")} ${theme.fg("toolOutput", cleanTitle)}`,
          width,
        ),
        truncatedBlocker: false,
      }
    case "cancelled":
      return {
        line: clampLine(
          `${theme.fg("muted", "×")} ${theme.fg("muted", cleanTitle)}`,
          width,
        ),
        truncatedBlocker: false,
      }
  }
}

const formatTaskExpandedLines = (
  task: DecodedTask,
  theme: Theme,
  width: number,
  extraMeta?: string,
): string[] => {
  const statusTag =
    typeof task.status === "string"
      ? task.status === "doing"
        ? "active"
        : task.status === "todo"
          ? "pending"
          : task.status
      : "blocked"
  const symbol =
    typeof task.status !== "string"
      ? theme.fg("warning", "!")
      : task.status === "doing"
        ? theme.fg("accent", "●")
        : task.status === "todo"
          ? theme.fg("muted", "○")
          : task.status === "done"
            ? theme.fg("success", "✓")
            : theme.fg("muted", "×")
  const metaParts = [statusTag, task.id, ...(extraMeta ? [extraMeta] : [])]
  const lines = wrapBlock(
    `${symbol} ${theme.fg("toolOutput", safeText(task.text))}`,
    width,
  )
  lines.push(
    ...wrapBlock(theme.fg("muted", `  ${metaParts.join(" · ")}`), width),
  )
  if (typeof task.status !== "string") {
    lines.push(
      ...wrapBlock(
        theme.fg("warning", `  Blocked: ${safeText(task.status.reason)}`),
        width,
      ),
    )
  }
  return lines
}

const countPageStatuses = (tasks: readonly DecodedTask[]) => {
  let done = 0
  let doing = 0
  let blocked = 0
  let todo = 0
  let cancelled = 0
  for (const task of tasks) {
    if (typeof task.status !== "string") blocked += 1
    else if (task.status === "done") done += 1
    else if (task.status === "doing") doing += 1
    else if (task.status === "todo") todo += 1
    else cancelled += 1
  }
  return { done, doing, blocked, todo, cancelled }
}

const formatCountsSummary = (
  tasks: readonly DecodedTask[],
  hasNext: boolean,
): string => {
  if (tasks.length === 0) return hasNext ? "0 tasks on this page" : "No tasks"
  const c = countPageStatuses(tasks)
  const parts: string[] = []
  if (c.done > 0) parts.push(`${c.done} done`)
  if (c.doing > 0) parts.push(`${c.doing} active`)
  if (c.blocked > 0) parts.push(`${c.blocked} blocked`)
  if (c.todo > 0) parts.push(`${c.todo} pending`)
  if (c.cancelled > 0) parts.push(`${c.cancelled} cancelled`)
  const joined = parts.join(" · ")
  return hasNext ? `${joined} (this page)` : joined
}

const prioritizePageTasks = (tasks: readonly DecodedTask[]) => {
  const doing: DecodedTask[] = []
  const blocked: DecodedTask[] = []
  const todo: DecodedTask[] = []
  const done: DecodedTask[] = []
  const cancelled: DecodedTask[] = []
  for (const task of tasks) {
    if (typeof task.status !== "string") blocked.push(task)
    else if (task.status === "doing") doing.push(task)
    else if (task.status === "todo") todo.push(task)
    else if (task.status === "done") done.push(task)
    else cancelled.push(task)
  }
  const unfinished = [...doing, ...blocked, ...todo]
  const settled = [...done, ...cancelled]
  if (unfinished.length > 0) {
    return {
      visible: unfinished.slice(0, MAX_COMPACT_ROWS),
      hiddenUnfinished: unfinished.slice(MAX_COMPACT_ROWS),
      hiddenSettled: settled,
    }
  }
  return {
    visible: settled.slice(0, MAX_COMPACT_ROWS),
    hiddenUnfinished: [] as DecodedTask[],
    hiddenSettled: settled.slice(MAX_COMPACT_ROWS),
  }
}

const formatHiddenSettled = (hiddenSettled: readonly DecodedTask[]): string => {
  const n = hiddenSettled.length
  const allDone = hiddenSettled.every(task => task.status === "done")
  const allCancelled = hiddenSettled.every(task => task.status === "cancelled")
  if (allDone) return `${n} completed ${n === 1 ? "task" : "tasks"} hidden`
  if (allCancelled) return `${n} cancelled ${n === 1 ? "task" : "tasks"} hidden`
  return `${n} settled ${n === 1 ? "task" : "tasks"} hidden`
}

const renderPageBodyCompact = (
  page: DecodedPage,
  theme: Theme,
  width: number,
  expandHint?: string,
): string[] => {
  const lines: string[] = []
  const hasNext = page.next !== null
  lines.push(
    clampLine(
      theme.fg("muted", formatCountsSummary(page.tasks, hasNext)),
      width,
    ),
  )
  const { visible, hiddenUnfinished, hiddenSettled } = prioritizePageTasks(
    page.tasks,
  )
  let truncatedBlocker = false
  for (const task of visible) {
    const rendered = formatTaskCompactLine(task, theme, width)
    lines.push(rendered.line)
    if (rendered.truncatedBlocker) truncatedBlocker = true
  }
  const hiddenBlocked = hiddenUnfinished.filter(
    task => typeof task.status !== "string",
  ).length
  const footerParts: string[] = []
  if (hiddenUnfinished.length > 0) {
    const labelPart =
      hiddenSettled.length > 0
        ? `${hiddenUnfinished.length} more unfinished`
        : `${hiddenUnfinished.length} more`
    footerParts.push(
      hiddenBlocked > 0 ? `${labelPart} (${hiddenBlocked} blocked)` : labelPart,
    )
  }
  if (hiddenSettled.length > 0) {
    footerParts.push(formatHiddenSettled(hiddenSettled))
  }
  if (hasNext) {
    footerParts.push("more pages not fetched")
  }
  if (expandHint !== undefined && (hiddenBlocked > 0 || truncatedBlocker)) {
    footerParts.push(expandHint)
  }
  if (footerParts.length > 0) {
    lines.push(
      clampLine(theme.fg("muted", `  ${footerParts.join(" · ")}`), width),
    )
  }
  return lines
}

const renderPageExpanded = (
  page: DecodedPage,
  theme: Theme,
  width: number,
): string[] => {
  const lines: string[] = []
  lines.push(
    clampLine(
      theme.fg(
        "muted",
        `${issueKey(page.issue)} · revision ${page.revision} · ${formatCountsSummary(page.tasks, page.next !== null)}`,
      ),
      width,
    ),
  )
  if (page.tasks.length === 0) {
    lines.push(clampLine(theme.fg("muted", "  No tasks"), width))
  } else {
    for (const task of page.tasks) {
      lines.push(...formatTaskExpandedLines(task, theme, width))
    }
  }
  if (page.next !== null) {
    lines.push(
      clampLine(
        theme.fg("muted", `  More pages not fetched (cursor: ${page.next})`),
        width,
      ),
    )
  }
  return lines
}

type SavedChangeKind =
  | "added"
  | "completed"
  | "blocked"
  | "transferred"
  | "edited"
  | "active"
  | "cancelled"
  | "updated"

interface ClassifiedSavedChange {
  readonly issue: IssueReference
  readonly id: string
  readonly revision: number | undefined
  readonly fields: typeof ChangedTaskSchema.Type.fields
  readonly kind: SavedChangeKind
  readonly displayTask: DecodedTask | undefined
}

const classifySavedChanges = (
  outcome: SavedOutcome,
  displayTasks: readonly {
    readonly issue: IssueReference
    readonly task: DecodedTask
  }[],
): readonly ClassifiedSavedChange[] => {
  const createdIds = new Set(outcome.result.created.map(row => row.id))
  const displayByKey = new Map<string, DecodedTask>()
  for (const row of displayTasks) {
    displayByKey.set(`${issueKey(row.issue)}:${row.task.id}`, row.task)
  }
  const seen = new Set<string>()
  const entries: ClassifiedSavedChange[] = []

  for (const row of outcome.result.changed) {
    const key = `${issueKey(row.issue)}:${row.id}`
    seen.add(row.id)
    const displayTask = displayByKey.get(key)
    let kind: SavedChangeKind
    if (createdIds.has(row.id)) {
      kind = "added"
    } else if (row.fields.includes("issue")) {
      kind = "transferred"
    } else if (
      row.fields.includes("status") &&
      displayTask?.status === "done"
    ) {
      kind = "completed"
    } else if (
      row.fields.includes("status") &&
      displayTask !== undefined &&
      typeof displayTask.status !== "string"
    ) {
      kind = "blocked"
    } else if (
      row.fields.includes("text") ||
      row.fields.includes("dependsOn")
    ) {
      kind = "edited"
    } else if (
      row.fields.includes("status") &&
      displayTask?.status === "doing"
    ) {
      kind = "active"
    } else if (
      row.fields.includes("status") &&
      displayTask?.status === "cancelled"
    ) {
      kind = "cancelled"
    } else {
      kind = "updated"
    }
    entries.push({
      issue: row.issue,
      id: row.id,
      revision: row.revision,
      fields: row.fields,
      kind,
      displayTask,
    })
  }

  for (const created of outcome.result.created) {
    if (seen.has(created.id)) continue
    const displayTask = displayByKey.get(
      `${issueKey(created.issue)}:${created.id}`,
    )
    entries.push({
      issue: created.issue,
      id: created.id,
      revision: undefined,
      fields: ["text", "status", "dependsOn"],
      kind: "added",
      displayTask,
    })
  }

  return entries
}

const savedHeaderSummary = (
  changes: readonly ClassifiedSavedChange[],
): string => {
  if (changes.length === 0) return "no changes"
  const counts: Record<SavedChangeKind, number> = {
    added: 0,
    completed: 0,
    blocked: 0,
    transferred: 0,
    edited: 0,
    active: 0,
    cancelled: 0,
    updated: 0,
  }
  for (const item of changes) counts[item.kind] += 1
  const parts: string[] = []
  if (counts.added > 0) parts.push(`${counts.added} added`)
  if (counts.completed > 0) parts.push(`${counts.completed} done`)
  if (counts.blocked > 0) parts.push(`${counts.blocked} blocked`)
  if (counts.transferred > 0) parts.push(`${counts.transferred} transferred`)
  if (counts.edited > 0) parts.push(`${counts.edited} edited`)
  if (counts.active > 0) parts.push(`${counts.active} active`)
  if (counts.cancelled > 0) parts.push(`${counts.cancelled} cancelled`)
  if (counts.updated > 0) parts.push(`${counts.updated} updated`)
  return parts.join(" · ")
}

const formatSavedChangeCompactLine = (
  entry: ClassifiedSavedChange,
  theme: Theme,
  width: number,
): string => {
  const titleText =
    entry.displayTask !== undefined
      ? label(entry.displayTask.text)
      : "task name unavailable"
  const titleStyled =
    entry.displayTask !== undefined
      ? theme.fg("toolOutput", titleText)
      : theme.fg("muted", titleText)

  if (
    entry.displayTask !== undefined &&
    typeof entry.displayTask.status !== "string"
  ) {
    const sym = entry.kind === "added" ? "+" : "!"
    return formatBlockedCompactLine(
      theme,
      sym,
      entry.displayTask.text,
      entry.displayTask.status.reason,
      width,
    ).line
  }

  switch (entry.kind) {
    case "added":
      return clampLine(`${theme.fg("success", "+")} ${titleStyled}`, width)
    case "completed":
      return clampLine(`${theme.fg("success", "✓")} ${titleStyled}`, width)
    case "blocked":
      return clampLine(`${theme.fg("warning", "!")} ${titleStyled}`, width)
    case "transferred":
      return clampLine(
        `${theme.fg("accent", "→")} ${titleStyled}${theme.fg("muted", " · transferred")}`,
        width,
      )
    case "edited":
      return clampLine(`${theme.fg("toolOutput", "~")} ${titleStyled}`, width)
    case "active":
      return clampLine(`${theme.fg("accent", "●")} ${titleStyled}`, width)
    case "cancelled":
      return clampLine(
        `${theme.fg("muted", "×")} ${theme.fg("muted", titleText)}`,
        width,
      )
    case "updated":
      return clampLine(`${theme.fg("muted", "~")} ${titleStyled}`, width)
  }
}

const groupSavedByIssue = (
  outcome: SavedOutcome,
  changes: readonly ClassifiedSavedChange[],
) => {
  const groups = new Map<
    string,
    {
      readonly issue: IssueReference
      readonly revision: number | undefined
      readonly items: ClassifiedSavedChange[]
    }
  >()
  for (const row of outcome.result.issues) {
    const key = issueKey(row.issue)
    if (!groups.has(key)) {
      groups.set(key, { issue: row.issue, revision: row.revision, items: [] })
    }
  }
  for (const change of changes) {
    const key = issueKey(change.issue)
    const existing = groups.get(key)
    if (existing !== undefined) {
      existing.items.push(change)
    } else {
      groups.set(key, {
        issue: change.issue,
        revision: change.revision,
        items: [change],
      })
    }
  }
  return [...groups.values()]
}

const renderProjectPlacementWarnings = (
  outcome: SavedOutcome,
  theme: Theme,
  width: number,
): string[] => {
  const nonLinked = (outcome.projectPlacement ?? []).filter(
    row => row.kind !== "linked",
  )
  const hasFailure = outcome.projectPlacementFailure !== undefined
  if (!hasFailure && nonLinked.length === 0) return []

  const lines: string[] = []
  lines.push(
    ...wrapBlock(
      theme.fg("warning", "Saved locally; remote Project updates incomplete:"),
      width,
    ),
  )
  for (const row of nonLinked) {
    const detail = "reason" in row ? `: ${label(row.reason)}` : ""
    lines.push(
      ...wrapBlock(
        theme.fg(
          "warning",
          `  ${issueKey(row.issue)} · Project ${row.kind}${detail}`,
        ),
        width,
      ),
    )
  }
  if (hasFailure) {
    lines.push(
      ...wrapBlock(
        theme.fg(
          "warning",
          `  Project placement: ${outcome.projectPlacementFailure}`,
        ),
        width,
      ),
    )
  }
  lines.push(
    ...wrapBlock(
      theme.fg(
        "muted",
        "Do not resubmit the saved task write; reconcile Project updates separately.",
      ),
      width,
    ),
  )
  return lines
}

const renderSavedCompact = (
  outcome: SavedOutcome,
  displayTasks: readonly {
    readonly issue: IssueReference
    readonly task: DecodedTask
  }[],
  theme: Theme,
  width: number,
): string[] => {
  const changes = classifySavedChanges(outcome, displayTasks)
  const groups = groupSavedByIssue(outcome, changes)
  const nonLinked = (outcome.projectPlacement ?? []).filter(
    row => row.kind !== "linked",
  )
  const projectIncomplete =
    outcome.projectPlacementFailure !== undefined || nonLinked.length > 0

  const [only] = changes
  if (
    !projectIncomplete &&
    outcome.result.receipt === "committed" &&
    changes.length === 1 &&
    groups.length === 1 &&
    only?.kind === "completed" &&
    only.fields.includes("text") &&
    only.displayTask
  ) {
    return [
      clampLine(
        `${theme.fg("success", "✓ edited · done")} ${theme.fg("toolOutput", label(only.displayTask.text))}`,
        width,
      ),
    ]
  }
  const summary = savedHeaderSummary(changes)
  const suffixParts: string[] = []
  if (outcome.result.receipt !== "committed")
    suffixParts.push(outcome.result.receipt)
  if (projectIncomplete) suffixParts.push("Project incomplete")

  const lines: string[] = [
    clampLine(
      renderHeader(
        theme,
        summary,
        projectIncomplete ? "warning" : "toolTitle",
        suffixParts.length > 0 ? suffixParts.join(" · ") : undefined,
      ),
      width,
    ),
  ]

  let remainingBudget = MAX_COMPACT_ROWS
  for (const group of groups) {
    if (group.items.length === 0) {
      lines.push(clampLine(theme.fg("muted", issueKey(group.issue)), width))
      continue
    }
    const toShow = group.items.slice(0, remainingBudget)
    const hiddenCount = group.items.length - toShow.length
    remainingBudget -= toShow.length

    if (toShow.length === 0) {
      lines.push(
        clampLine(
          theme.fg("muted", `${issueKey(group.issue)} · ${hiddenCount} more`),
          width,
        ),
      )
      continue
    }

    const issue = theme.fg("muted", issueKey(group.issue))
    const combined = `${lines[0]}${theme.fg("muted", " · ")}${issue}`
    if (groups.length === 1 && visibleWidth(combined) <= width) {
      lines[0] = combined
    } else {
      lines.push(clampLine(issue, width))
    }
    for (const item of toShow) {
      lines.push(formatSavedChangeCompactLine(item, theme, width))
    }
    if (hiddenCount > 0) {
      lines.push(clampLine(theme.fg("muted", `  ${hiddenCount} more`), width))
    }
  }

  lines.push(...renderProjectPlacementWarnings(outcome, theme, width))
  return lines
}

const renderSavedExpanded = (
  outcome: SavedOutcome,
  displayTasks: readonly {
    readonly issue: IssueReference
    readonly task: DecodedTask
  }[],
  theme: Theme,
  width: number,
): string[] => {
  const changes = classifySavedChanges(outcome, displayTasks)
  const groups = groupSavedByIssue(outcome, changes)
  const nonLinked = (outcome.projectPlacement ?? []).filter(
    row => row.kind !== "linked",
  )
  const projectIncomplete =
    outcome.projectPlacementFailure !== undefined || nonLinked.length > 0

  const summary = savedHeaderSummary(changes)
  const lines: string[] = [
    clampLine(
      renderHeader(
        theme,
        summary,
        projectIncomplete ? "warning" : "toolTitle",
        outcome.result.receipt,
      ),
      width,
    ),
  ]

  for (const group of groups) {
    const rev =
      group.revision === undefined ? "" : ` · revision ${group.revision}`
    lines.push(
      clampLine(theme.fg("muted", `${issueKey(group.issue)}${rev}`), width),
    )
    if (group.items.length === 0) {
      lines.push(
        clampLine(
          theme.fg("muted", "  No task rows changed on this issue"),
          width,
        ),
      )
      continue
    }
    for (const item of group.items) {
      const fieldsLabel =
        item.fields.length > 0 ? `fields: ${item.fields.join(", ")}` : undefined
      if (item.displayTask !== undefined) {
        const meta = [item.kind, ...(fieldsLabel ? [fieldsLabel] : [])].join(
          " · ",
        )
        lines.push(
          ...formatTaskExpandedLines(item.displayTask, theme, width, meta),
        )
      } else {
        const meta = [
          item.kind,
          item.id,
          ...(fieldsLabel ? [fieldsLabel] : []),
        ].join(" · ")
        lines.push(
          ...wrapBlock(
            theme.fg(
              "muted",
              `  Task details unavailable at saved revision (${meta})`,
            ),
            width,
          ),
        )
      }
    }
  }

  lines.push(...renderProjectPlacementWarnings(outcome, theme, width))
  return lines
}

const renderOutcomeCompact = (
  details: DecodedDetails,
  theme: Theme,
  width: number,
  expandHint?: string,
): string[] => {
  const { outcome } = details
  switch (outcome.kind) {
    case "saved":
      return renderSavedCompact(
        outcome,
        details.displayTasks ?? [],
        theme,
        width,
      )
    case "page":
      return [
        clampLine(renderHeader(theme, issueKey(outcome.page.issue)), width),
        ...renderPageBodyCompact(outcome.page, theme, width, expandHint),
      ]
    case "pages": {
      const count = outcome.pages.length
      const lines: string[] = [
        clampLine(
          renderHeader(theme, `${count} ${count === 1 ? "issue" : "issues"}`),
          width,
        ),
      ]
      if (count === 0) {
        lines.push(clampLine(theme.fg("muted", "No issues queried"), width))
        return lines
      }
      for (const row of outcome.pages) {
        lines.push(clampLine(theme.fg("muted", issueKey(row.issue)), width))
        if (row.page === null) {
          lines.push(
            clampLine(theme.fg("muted", "  No local task state"), width),
          )
        } else {
          lines.push(
            ...renderPageBodyCompact(row.page, theme, width, expandHint),
          )
        }
      }
      return lines
    }
    case "task":
      return [
        clampLine(renderHeader(theme, issueKey(outcome.detail.issue)), width),
        formatTaskCompactLine(outcome.detail.task, theme, width).line,
      ]
    case "issue_detail": {
      const title =
        outcome.view.detail === null
          ? "GitHub metadata unavailable"
          : label(outcome.view.detail.title)
      const lines: string[] = [
        clampLine(renderHeader(theme, issueKey(outcome.view.issue)), width),
        clampLine(
          theme.fg(
            outcome.view.detail === null ? "warning" : "toolOutput",
            title,
          ),
          width,
        ),
      ]
      if (outcome.view.tasks === null) {
        lines.push(clampLine(theme.fg("muted", "No local task state"), width))
      } else {
        lines.push(
          ...renderPageBodyCompact(
            outcome.view.tasks,
            theme,
            width,
            expandHint,
          ),
        )
      }
      return lines
    }
    case "issue_list": {
      const count = outcome.view.issues.length
      const hasNext = outcome.view.pageInfo.hasNextPage
      const countLabel = hasNext
        ? `${count} ${count === 1 ? "issue" : "issues"} on this page · more pages not fetched`
        : `${count} ${count === 1 ? "issue" : "issues"}`
      const lines: string[] = [
        clampLine(
          renderHeader(theme, outcome.view.repository, "toolTitle", countLabel),
          width,
        ),
      ]
      if (count === 0) {
        lines.push(
          clampLine(
            theme.fg(
              "muted",
              hasNext ? "No issues on this page" : "No matching issues",
            ),
            width,
          ),
        )
        return lines
      }
      for (const row of outcome.view.issues.slice(0, MAX_COMPACT_ROWS)) {
        const taskMeta =
          row.tasks === null
            ? "no local task state"
            : formatCountsSummary(row.tasks.tasks, row.tasks.next !== null)
        lines.push(
          clampLine(
            `${theme.fg("muted", issueKey(row.metadata.issue))} ${theme.fg("toolOutput", label(row.metadata.title))}${theme.fg("muted", ` · ${taskMeta}`)}`,
            width,
          ),
        )
      }
      if (count > MAX_COMPACT_ROWS) {
        lines.push(
          clampLine(
            theme.fg("muted", `  ${count - MAX_COMPACT_ROWS} more issues`),
            width,
          ),
        )
      }
      return lines
    }
    case "missing_issue":
      return [
        clampLine(renderHeader(theme, issueKey(outcome.issue)), width),
        clampLine(theme.fg("muted", "No local task state"), width),
      ]
    case "missing_task":
      return [
        clampLine(renderHeader(theme, issueKey(outcome.target.issue)), width),
        clampLine(
          theme.fg("muted", `Task ${outcome.target.id.slice(0, 8)} not found`),
          width,
        ),
      ]
    case "failed":
      return [
        clampLine(
          renderHeader(theme, `failed (${label(outcome.code)})`, "error"),
          width,
        ),
        ...wrapBlock(theme.fg("error", safeText(outcome.message)), width),
      ]
    case "unknown":
      return [
        clampLine(renderHeader(theme, "completion unknown", "warning"), width),
        ...wrapBlock(theme.fg("warning", safeText(outcome.message)), width),
        ...wrapBlock(
          theme.fg(
            "muted",
            "Reconcile the original request; do not retry with a new identity.",
          ),
          width,
        ),
      ]
    case "unconfirmed":
      return [
        clampLine(
          renderHeader(theme, `write unconfirmed (${outcome.stop})`, "error"),
          width,
        ),
        ...wrapBlock(theme.fg("error", safeText(outcome.message)), width),
        ...wrapBlock(
          theme.fg(
            "muted",
            "Reconcile retained invocation/effect details before retrying; do not select replacement work.",
          ),
          width,
        ),
      ]
    case "interrupted":
      return [
        clampLine(renderHeader(theme, "interrupted", "warning"), width),
        clampLine(theme.fg("muted", "Task operation interrupted."), width),
      ]
    case "next_progress":
      return [
        clampLine(
          theme.fg(
            "muted",
            `Selecting issue · ${label(outcome.progress.stage)} · ${outcome.progress.reads} source reads`,
          ),
          width,
        ),
      ]
    case "issue_next": {
      const next = outcome.result
      if (next.kind === "none") {
        return [
          clampLine(renderHeader(theme, "next"), width),
          clampLine(theme.fg("muted", "No eligible issue selected"), width),
        ]
      }
      if (next.kind === "review") {
        return [
          clampLine(
            renderHeader(
              theme,
              "review",
              "toolTitle",
              issueKey(next.observed.issue),
            ),
            width,
          ),
          clampLine(
            theme.fg("muted", "Assignees and Project status unchanged."),
            width,
          ),
        ]
      }
      const target = next.receipt.trace.target
      if (next.receipt.kind === "verified") {
        return [
          clampLine(
            renderHeader(theme, "picked up", "success", issueKey(target.issue)),
            width,
          ),
          ...wrapBlock(
            theme.fg(
              "muted",
              `Assigned to ${label(target.viewer.login)} · In progress verified at readback; not exclusive ownership.`,
            ),
            width,
          ),
        ]
      }
      return [
        clampLine(
          renderHeader(
            theme,
            `pickup ${next.receipt.kind}`,
            "warning",
            issueKey(target.issue),
          ),
          width,
        ),
        ...wrapBlock(
          theme.fg(
            "warning",
            `Assignment ${next.receipt.trace.assignment} · status ${next.receipt.trace.status}`,
          ),
          width,
        ),
        ...wrapBlock(
          theme.fg(
            "muted",
            "Reconcile retained effects; do not automatically retry or select another issue.",
          ),
          width,
        ),
      ]
    }
  }
}

const renderOutcomeExpanded = (
  details: DecodedDetails,
  theme: Theme,
  width: number,
): string[] => {
  const { outcome } = details
  switch (outcome.kind) {
    case "saved":
      return renderSavedExpanded(
        outcome,
        details.displayTasks ?? [],
        theme,
        width,
      )
    case "page":
      return [
        clampLine(renderHeader(theme, issueKey(outcome.page.issue)), width),
        ...renderPageExpanded(outcome.page, theme, width),
      ]
    case "pages": {
      const count = outcome.pages.length
      const lines: string[] = [
        clampLine(
          renderHeader(theme, `${count} ${count === 1 ? "issue" : "issues"}`),
          width,
        ),
      ]
      for (const row of outcome.pages) {
        if (row.page === null) {
          lines.push(
            clampLine(
              theme.fg("muted", `${issueKey(row.issue)} · no local task state`),
              width,
            ),
          )
        } else {
          lines.push(...renderPageExpanded(row.page, theme, width))
        }
      }
      return lines
    }
    case "task": {
      const rev =
        outcome.detail.revision === undefined
          ? ""
          : ` · revision ${outcome.detail.revision}`
      return [
        clampLine(renderHeader(theme, issueKey(outcome.detail.issue)), width),
        clampLine(
          theme.fg("muted", `${issueKey(outcome.detail.issue)}${rev}`),
          width,
        ),
        ...formatTaskExpandedLines(outcome.detail.task, theme, width),
      ]
    }
    case "issue_detail": {
      const title =
        outcome.view.detail === null
          ? "GitHub metadata unavailable"
          : safeText(outcome.view.detail.title)
      const lines: string[] = [
        clampLine(renderHeader(theme, issueKey(outcome.view.issue)), width),
        ...wrapBlock(
          theme.fg(
            outcome.view.detail === null ? "warning" : "toolOutput",
            title,
          ),
          width,
        ),
      ]
      if (outcome.view.tasks === null) {
        lines.push(clampLine(theme.fg("muted", "No local task state"), width))
      } else {
        lines.push(...renderPageExpanded(outcome.view.tasks, theme, width))
      }
      return lines
    }
    case "issue_list": {
      const count = outcome.view.issues.length
      const hasNext = outcome.view.pageInfo.hasNextPage
      const lines: string[] = [
        clampLine(
          renderHeader(
            theme,
            outcome.view.repository,
            "toolTitle",
            `${count} ${count === 1 ? "issue" : "issues"}${hasNext ? " on this page · more pages not fetched" : ""}`,
          ),
          width,
        ),
      ]
      for (const row of outcome.view.issues) {
        lines.push(
          ...wrapBlock(
            `${theme.fg("muted", issueKey(row.metadata.issue))} ${theme.fg("toolOutput", safeText(row.metadata.title))}`,
            width,
          ),
        )
        if (row.tasks === null) {
          lines.push(
            clampLine(theme.fg("muted", "  No local task state"), width),
          )
        } else {
          lines.push(...renderPageExpanded(row.tasks, theme, width))
        }
      }
      return lines
    }
    default:
      return renderOutcomeCompact(details, theme, width)
  }
}

const serialize = (value: unknown): string => {
  const result = Either.try({
    try: () => JSON.stringify(value, null, 2),
    catch: () => "Stored details could not be serialized",
  })
  return Either.isLeft(result)
    ? result.left
    : (result.right ?? "No stored value")
}

export const registerTaskPresentation = (
  pi: import("@earendil-works/pi-coding-agent").ExtensionAPI,
): void => {
  pi.registerToolRenderer((name, next) =>
    name === "task" ? taskRenderers : next(),
  )
  pi.registerCommand("task-details", {
    description: "Inspect a retained task call and receipt without running it",
    handler: async (_args, ctx) => {
      if (!ctx.hasUI) return
      const calls = new Map<string, unknown>()
      const records = new Map<string, unknown>()
      for (const entry of ctx.sessionManager.getBranch()) {
        if (entry.type !== "message") continue
        const message = entry.message
        if (message.role === "assistant") {
          for (const block of message.content) {
            if (block.type === "toolCall" && block.name === "task")
              calls.set(block.id, block.arguments)
          }
        } else if (
          message.role === "toolResult" &&
          message.toolName === "task"
        ) {
          const args = calls.get(message.toolCallId)
          const action = record(args)?.action
          const title = `${records.size + 1}. ${typeof action === "string" ? label(action) : "task"} · ${label(message.toolCallId)}`
          records.set(title, {
            arguments: args,
            toolCallId: message.toolCallId,
            content: message.content,
            details: message.details,
            isError: message.isError,
          })
          calls.delete(message.toolCallId)
        }
      }
      if (!records.size)
        return ctx.ui.notify("No saved task results on this branch.", "info")
      const selected = await ctx.ui.select(
        "Task details · newest first",
        [...records.keys()].reverse(),
      )
      if (selected !== undefined && records.has(selected)) {
        await ctx.ui.editor(
          "Task details · edits discarded",
          safeText(serialize(records.get(selected))),
        )
      }
    },
  })
}

type TaskResultRenderer = NonNullable<ToolRenderers["renderResult"]>

const renderExternalResult = (
  result: Parameters<TaskResultRenderer>[0],
  context: Parameters<TaskResultRenderer>[3],
  theme: Theme,
  width: number,
  expanded: boolean,
  partial: boolean,
): string[] => {
  const args = record(context?.args)
  const query = record(args?.query)
  const targets = Array.isArray(args?.issues)
    ? args.issues
    : Array.isArray(args?.queries)
      ? args.queries.map(row => record(row)?.issue)
      : [args?.issue ?? query?.issue]
  const target = targets
    .filter(value => Either.isRight(decodeIssueReference(value)))
    .map(issueLabel)
  const scope = target.length
    ? target.join(", ")
    : typeof query?.repository === "string"
      ? label(query.repository)
      : ""
  const action = typeof args?.action === "string" ? label(args.action) : "task"
  const blocked = record(result.details)?.blockedBeforeExecution === true
  const status = blocked
    ? "Blocked - not run"
    : partial
      ? "In progress"
      : "Result unconfirmed"
  const lines = [clampLine(theme.fg("warning", status), width)]
  if (scope || action !== "task")
    lines.push(clampLine(`${action} ${scope}`.trim(), width))
  const reason = result.content.find(part => part.type === "text")
  if (
    (blocked || context?.isError) &&
    reason?.type === "text" &&
    reason.text.trim() &&
    !/^[\s]*[\[{]/.test(reason.text)
  ) {
    const text = label(reason.text)
    lines.push(
      ...(expanded ? wrapTextWithAnsi(text, width) : [clampLine(text, width)]),
    )
  } else if (!partial && !expanded) {
    lines.push(clampLine("Check /task-details", width))
  }
  return lines
}

const resultCardTitle = (
  decoded: Either.Either<Schema.Schema.Type<typeof DetailsSchema>, unknown>,
  theme: Theme,
): string => {
  if (Either.isLeft(decoded)) return theme.fg("warning", "Task")
  const { outcome } = decoded.right
  if (outcome.kind === "saved") return theme.fg("accent", "Updated tasks")
  if (outcome.kind === "failed") return theme.fg("error", "✕ Task failed")
  if (
    outcome.kind === "unknown" ||
    outcome.kind === "unconfirmed" ||
    outcome.kind === "interrupted"
  )
    return theme.fg("warning", "! Task outcome uncertain")
  if (outcome.kind === "issue_next") return theme.fg("accent", "Next issue")
  return theme.fg("accent", "Tasks")
}

export const taskRenderers: Required<ToolRenderers> = {
  renderShell: "self",
  renderCall: (args, theme, context) => {
    const state = cardState(context)
    if (state !== undefined) state.suppressCall = false
    const ctx = record(context)
    const expanded = ctx?.expanded === true
    const argsComplete = ctx?.argsComplete !== false
    const timing = formatTimingRight(context, false)
    return createComponent(width => {
      if (state?.suppressCall === true) return []
      const safeWidth = Math.max(width, 16)
      const innerWidth = Math.max(safeWidth - 6, 4)
      const body = renderCallLines(
        args,
        theme,
        innerWidth,
        expanded,
        argsComplete,
      )
      return renderClosedCard(
        theme,
        safeWidth,
        callActionTitle(args, theme),
        body,
        timing,
      )
    })
  },
  renderResult: (result, { expanded, isPartial }, theme, context) => {
    const state = cardState(context)
    const replacePreview = !isPartial
    if (state !== undefined) state.suppressCall = replacePreview

    const decoded = Schema.decodeUnknownEither(DetailsSchema)(result.details)
    const expandHint = context?.keyHint?.(
      "app.tools.expand",
      "for full details",
    )
    const timing = formatTimingRight(context, !isPartial)

    return createComponent(width => {
      const safeWidth = Math.max(width, 16)
      const innerWidth = Math.max(safeWidth - 6, 4)
      const lines: string[] = []
      if (Either.isLeft(decoded)) {
        lines.push(
          ...renderExternalResult(
            result,
            context,
            theme,
            innerWidth,
            expanded,
            isPartial,
          ),
        )
      } else {
        const details = decoded.right
        lines.push(
          ...(expanded
            ? renderOutcomeExpanded(details, theme, innerWidth)
            : renderOutcomeCompact(details, theme, innerWidth, expandHint)),
        )
        if (details.output === "unavailable") {
          lines.push(
            clampLine(
              theme.fg("muted", "Model output unavailable; see /task-details."),
              innerWidth,
            ),
          )
        }
      }

      if (expanded && !isPartial)
        lines.push(
          clampLine(
            theme.fg("muted", "/task-details · technical details"),
            innerWidth,
          ),
        )

      return renderClosedCard(
        theme,
        safeWidth,
        resultCardTitle(decoded, theme),
        lines,
        timing,
      )
    })
  },
}
