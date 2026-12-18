import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { join } from "node:path"
import { openSqliteTaskStore } from "./sqlite-store.ts"
import { createIssueNextPicker, type IssuePickupTarget } from "./pickup.ts"
import { GitHubUserSchema } from "./github-user.ts"
import {
  GitHubInProgressTargetSchema,
  GitHubIssueNodeIdSchema,
  ProjectItemIdSchema,
} from "./github-project-read.ts"
import { selectIssueAssignment } from "./selector.ts"
import { visibleWidth } from "@earendil-works/pi-tui"
import { Effect, Either, Option, Schema } from "effect"
import { decodeIssueReference } from "./identity.ts"
import {
  MutationBatchIdSchema,
  TaskIdSchema,
  StatusSchema,
  type IssueTask,
} from "./model.ts"
import {
  createTaskTool,
  type TaskToolDetails,
  type TaskExecutionOutcome,
} from "./tool.ts"

const decodeIssue = (repository: string, number: number) => {
  const decoded = decodeIssueReference({ repository, number })
  assert.ok(Either.isRight(decoded))
  return decoded.right
}

const issue = decodeIssue("0xgleb/dotconfig", 228)
const issueTwo = decodeIssue("0xgleb/dotconfig", 229)

const taskId = (suffix: number) =>
  Schema.decodeUnknownSync(TaskIdSchema)(
    `10000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`,
  )

const id = taskId(1)
const batchId = Schema.decodeUnknownSync(MutationBatchIdSchema)(
  "20000000-0000-4000-8000-000000000001",
)
const blockedStatus = (reason: string) =>
  Schema.decodeUnknownSync(StatusSchema)({ _tag: "blocked", reason })

const task: IssueTask = {
  id,
  text: "Render task names",
  status: blockedStatus("Needs terminal verification"),
}
const tool = createTaskTool({
  store: {
    apply: () => Effect.die("Read-only renderer fixture"),
    readTask: () => Effect.succeed(Option.none()),
    readTasks: () => Effect.succeed(Option.none()),
    readManyTasks: () => Effect.succeed([]),
  },
  contextForCall: () => Effect.die("Read-only renderer fixture"),
  renderOutput: outcome => Effect.succeed(JSON.stringify(outcome)),
})

const plainTheme = {
  fg: (_color: string, value: string) => value,
  bold: (value: string) => value,
}

const taggedTheme = {
  fg: (color: string, value: string) => `[${color}:${value}]`,
  bold: (value: string) => value,
}
type RenderContext = Parameters<NonNullable<typeof tool.renderResult>>[3]

const renderContext = (
  toolCallId: string,
  expanded = false,
): RenderContext => ({
  args: { action: "read" },
  toolCallId,
  invalidate: () => {},
  lastComponent: undefined,
  state: {},
  cwd: process.cwd(),
  executionStarted: true,
  argsComplete: true,
  isPartial: false,
  expanded,
  showImages: false,
  isError: false,
  durationMs: undefined,
  outputPad: 0,
  keyHint: () => "expand",
  keyText: () => "expand",
})

const render = (
  outcome: TaskExecutionOutcome,
  options: {
    readonly expanded?: boolean
    readonly isPartial?: boolean
    readonly width?: number
    readonly displayTasks?: TaskToolDetails["displayTasks"]
    readonly invocation?: TaskToolDetails["invocation"]
    readonly output?: TaskToolDetails["output"]
    readonly args?: Record<string, unknown>
    readonly state?: Record<string, unknown>
    readonly theme?: typeof plainTheme
  } = {},
): string => {
  assert.ok(tool.renderResult, "Task results need a registered SDK renderer")
  const width = options.width ?? 100
  const details: TaskToolDetails = {
    outcome,
    output: options.output ?? "complete",
    ...(options.displayTasks === undefined
      ? {}
      : { displayTasks: options.displayTasks }),
    ...(options.invocation === undefined
      ? {}
      : { invocation: options.invocation }),
  }
  const component = tool.renderResult(
    { content: [{ type: "text", text: JSON.stringify(outcome) }], details },
    {
      expanded: options.expanded ?? false,
      isPartial: options.isPartial ?? false,
    },
    (options.theme ?? plainTheme) as Parameters<
      NonNullable<typeof tool.renderResult>
    >[2],
    {
      ...renderContext("render-call", options.expanded),
      isPartial: options.isPartial ?? false,
      args: options.args ?? {},
      state: options.state ?? {},
    } as Parameters<NonNullable<typeof tool.renderResult>>[3],
  )
  const lines = component.render(width)
  assert.ok(
    lines.every(line => visibleWidth(line) <= width),
    `Expected all lines <= width ${width}, got: ${JSON.stringify(lines)}`,
  )
  return lines.join("\n")
}

test("registered task renderer shows task names, status and blockers before receipts", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "page",
    page: { issue, revision: 7, tasks: [task], next: id },
  }
  const text = render(outcome)
  assert.match(text, /0xgleb\/dotconfig#228/)
  assert.match(text, /Render task names/)
  assert.match(text, /blocked/)
  assert.match(text, /Needs terminal verification/)
  assert.match(text, /this page/)
  assert.match(text, /more pages not fetched/)
  assert.doesNotMatch(text, /"revision"/)
  assert.doesNotMatch(text, new RegExp(id))
  const expanded = render(outcome, { expanded: true })
  assert.match(expanded, new RegExp(id))
  assert.doesNotMatch(expanded, /"revision": 7/)
  assert.match(expanded, /revision 7/)
})

test("completed writes group by issue, avoid double-counting additions as edits, and omit routine retry advice", () => {
  const ids = [taskId(1), taskId(2), taskId(3), taskId(4)]
  const outcome: TaskExecutionOutcome = {
    kind: "saved",
    result: {
      kind: "saved",
      receipt: "committed",
      batchId,
      issues: [{ issue, revision: 4 }],
      changed: ids.map(rowId => ({
        issue,
        id: rowId,
        revision: 4,
        fields: ["text", "status", "dependsOn"] as const,
      })),
      created: ids.map((rowId, index) => ({
        issue,
        key: `t${index + 1}` as never,
        id: rowId,
      })),
      eventCount: 4,
    },
  }
  const displayTasks = [
    {
      issue,
      task: {
        id: ids[0]!,
        text: "Validate imported records",
        status: "todo" as const,
      },
    },
    {
      issue,
      task: {
        id: ids[1]!,
        text: "Preserve ordering on restart",
        status: "todo" as const,
      },
    },
    {
      issue,
      task: {
        id: ids[2]!,
        text: "Report duplicate entries",
        status: "todo" as const,
      },
    },
  ]

  const compact = render(outcome, { displayTasks })
  assert.match(
    compact.split("\n")[2]!,
    /Tasks · 4 added · 0xgleb\/dotconfig#228/,
  )
  assert.doesNotMatch(compact, /edited|changed/)
  assert.doesNotMatch(compact, /do not resubmit/i)
  assert.doesNotMatch(compact, /revision 4/)
  assert.equal(compact.match(/0xgleb\/dotconfig#228/g)?.length, 1)
  assert.match(compact, /\+ Validate imported records/)
  assert.match(compact, /\+ Preserve ordering on restart/)
  assert.match(compact, /\+ Report duplicate entries/)
  assert.match(compact, /1 more/)

  const expanded = render(outcome, {
    expanded: true,
    displayTasks,
    args: { action: "apply", operations: [{ op: "add", text: "Requested" }] },
    invocation: { sessionId: "session-1", toolCallId: "call-1" },
  })
  assert.match(expanded, /revision 4/)
  assert.match(expanded, /Task details unavailable at saved revision/)
  assert.doesNotMatch(expanded, /Arguments|session-1|call-1|Retained output/)
  assert.match(expanded, /task-details/)
  assert.match(expanded, new RegExp(ids[3]!))
})

test("writes distinguish additions, edits, completions, transfers and blockers without fabricating unconfirmed changes", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "saved",
    result: {
      kind: "saved",
      receipt: "committed",
      batchId,
      issues: [
        { issue, revision: 9 },
        { issue: issueTwo, revision: 2 },
      ],
      changed: [
        {
          issue,
          id: taskId(10),
          revision: 9,
          fields: ["status"],
        },
        {
          issue,
          id: taskId(11),
          revision: 9,
          fields: ["text"],
        },
        {
          issue: issueTwo,
          id: taskId(12),
          revision: 2,
          fields: ["issue"],
        },
        {
          issue: issueTwo,
          id: taskId(13),
          revision: 2,
          fields: ["status"],
        },
      ],
      created: [],
      eventCount: 4,
    },
  }
  const displayTasks = [
    {
      issue,
      task: {
        id: taskId(10),
        text: "Ship compact card",
        status: "done" as const,
      },
    },
    {
      issue,
      task: {
        id: taskId(11),
        text: "Refine truncation copy",
        status: "todo" as const,
      },
    },
    {
      issue: issueTwo,
      task: {
        id: taskId(12),
        text: "Move follow-up task",
        status: blockedStatus("Waiting on upstream"),
      },
    },
  ]

  const compact = render(outcome, {
    displayTasks,
    args: {
      action: "apply",
      operations: [{ op: "status", status: "done" }],
    },
  })
  assert.match(compact, /1 done/)
  assert.match(compact, /1 edited/)
  assert.match(compact, /1 transferred/)
  assert.match(compact, /1 updated/)
  assert.match(compact, /✓ Ship compact card/)
  assert.match(compact, /~ Refine truncation copy/)
  assert.match(compact, /! Move follow-up task · blocked: Waiting on upstream/)
  assert.match(compact, /1 more/)
  assert.equal(compact.match(/0xgleb\/dotconfig#228/g)?.length, 1)
  assert.equal(compact.match(/0xgleb\/dotconfig#229/g)?.length, 1)
})

test("missing displayTasks names never hide confirmed writes", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "saved",
    result: {
      kind: "saved",
      receipt: "committed",
      batchId,
      issues: [{ issue, revision: 3 }],
      changed: [
        {
          issue,
          id: taskId(20),
          revision: 3,
          fields: ["text", "status", "dependsOn"],
        },
      ],
      created: [{ issue, key: "k1" as never, id: taskId(20) }],
      eventCount: 1,
    },
  }
  const compact = render(outcome, {
    displayTasks: [],
    args: {
      action: "apply",
      operations: [{ op: "add", text: "Requested name not confirmed" }],
    },
  })
  assert.match(compact, /Tasks · 1 added/)
  assert.match(compact, /\+ task name unavailable/)
  assert.doesNotMatch(compact, /Requested name not confirmed/)
})

test("reads prioritize active, blocked and pending over completed rows and separate hidden rows from unfetched pages", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "page",
    page: {
      issue,
      revision: 12,
      tasks: [
        { id: taskId(1), text: "Completed first", status: "done" },
        { id: taskId(2), text: "Completed second", status: "done" },
        { id: taskId(3), text: "Completed third", status: "done" },
        { id: taskId(4), text: "Pending task", status: "todo" },
        {
          id: taskId(5),
          text: "Blocked task",
          status: blockedStatus("Waiting on schema"),
        },
        { id: taskId(6), text: "Active task", status: "doing" },
      ],
      next: null,
    },
  }

  const compact = render(outcome)
  const lines = compact.split("\n")
  assert.match(lines[2]!, /Tasks · 0xgleb\/dotconfig#228/)
  assert.match(lines[3]!, /3 done · 1 active · 1 blocked · 1 pending/)
  assert.doesNotMatch(lines[3]!, /this page/)
  assert.match(lines[4]!, /│  ● Active task\s+│/)
  assert.match(lines[5]!, /│  ! Blocked task · blocked: Waiting on schema\s+│/)
  assert.match(lines[6]!, /│  ○ Pending task\s+│/)
  assert.match(lines[7]!, /3 completed tasks hidden/)
  assert.doesNotMatch(compact, /more pages not fetched/)

  const paginated = render({
    kind: "page",
    page: { ...outcome.page, next: taskId(6) },
  })
  assert.match(paginated, /\(this page\)/)
  assert.match(paginated, /3 completed tasks hidden/)
  assert.match(paginated, /more pages not fetched/)
})

test("reads keep empty results distinct from unavailable data", () => {
  const emptyPage = render({
    kind: "page",
    page: { issue, revision: 1, tasks: [], next: null },
  })
  assert.match(emptyPage, /No tasks/)
  assert.doesNotMatch(emptyPage, /no local task state/i)

  const missingIssue = render({ kind: "missing_issue", issue })
  assert.match(missingIssue, /No local task state/)
  assert.doesNotMatch(missingIssue, /No tasks/)

  const unavailableMeta = render({
    kind: "issue_detail",
    view: {
      issue,
      detail: null,
      tasks: { issue, revision: 1, tasks: [], next: null },
    } as never,
  })
  assert.match(unavailableMeta, /GitHub metadata unavailable/)
  assert.match(unavailableMeta, /No tasks/)
})

test("compact rows truncate visibly without wrapping at narrow widths and apply semantic theme colors", () => {
  const longTitle =
    "Validate imported records and preserve deterministic ordering across restarts without losing entries"
  const outcome: TaskExecutionOutcome = {
    kind: "page",
    page: {
      issue,
      revision: 2,
      tasks: [
        { id: taskId(1), text: longTitle, status: "doing" },
        {
          id: taskId(2),
          text: longTitle,
          status: blockedStatus("Upstream schema migration pending review"),
        },
        { id: taskId(3), text: longTitle, status: "todo" },
      ],
      next: null,
    },
  }

  for (const width of [36, 48, 80]) {
    const lines: string[] = render(outcome, { width }).split("\n")
    // Top border + blank + header + counts + 3 single-line tasks (+ optional expand hint) + blank + bottom border
    const taskRows = lines.slice(4, 7)
    assert.equal(taskRows.length, 3)
    assert.ok(lines.length <= 10)
    assert.ok(lines.every(line => visibleWidth(line) <= width))
    assert.doesNotMatch(lines.join("\n"), /\x1b\[0m/u)
    assert.match(taskRows[0]!, /│  ● .*…/)
    assert.match(taskRows[1]!, /│  ! .*blocked:/)
    assert.match(taskRows[2]!, /│  ○ .*…/)
  }

  const coloredSaved = render(
    {
      kind: "saved",
      result: {
        kind: "saved",
        receipt: "committed",
        batchId,
        issues: [{ issue, revision: 2 }],
        changed: [
          {
            issue,
            id: taskId(1),
            revision: 2,
            fields: ["text", "status", "dependsOn"],
          },
          { issue, id: taskId(2), revision: 2, fields: ["status"] },
          { issue, id: taskId(3), revision: 2, fields: ["status"] },
        ],
        created: [{ issue, key: "a" as never, id: taskId(1) }],
        eventCount: 3,
      },
    },
    {
      theme: taggedTheme,
      width: 150,
      displayTasks: [
        { issue, task: { id: taskId(1), text: "Added task", status: "todo" } },
        { issue, task: { id: taskId(2), text: "Done task", status: "done" } },
        {
          issue,
          task: {
            id: taskId(3),
            text: "Blocked task",
            status: blockedStatus("Needs key"),
          },
        },
      ],
    },
  )
  assert.match(coloredSaved, /\[success:\+\]/)
  assert.match(coloredSaved, /\[success:✓\]/)
  assert.match(coloredSaved, /\[warning:!\]/)
  assert.match(coloredSaved, /\[warning: · blocked: Needs key\]/)
  assert.match(coloredSaved, /\[muted:0xgleb\/dotconfig#228\]/)
})

test("completed result suppresses call preview via shared renderer state while partial result keeps preview", () => {
  assert.ok(tool.renderCall)
  assert.ok(tool.renderResult)
  const sharedState: Record<string, unknown> = {}
  const args = {
    action: "apply" as const,
    issues: [issue],
    operations: [
      { op: "add" as const, issue, key: "a", text: "Duplicate preview check" },
    ],
  }

  // Before result: call preview renders.
  const callBefore = tool.renderCall(
    args,
    plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
    { expanded: false, state: sharedState } as Parameters<
      NonNullable<typeof tool.renderCall>
    >[2],
  )
  assert.match(
    callBefore.render(80).join("\n"),
    /0xgleb\/dotconfig#228 · 1 operation/,
  )

  // During partial result: call preview stays visible.
  const callPartial = tool.renderCall(
    args,
    plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
    { expanded: false, state: sharedState } as Parameters<
      NonNullable<typeof tool.renderCall>
    >[2],
  )
  tool.renderResult(
    {
      content: [{ type: "text", text: "progress" }],
      details: {
        outcome: {
          kind: "next_progress",
          progress: { stage: "tasks", reads: 1 },
        },
        output: "complete",
      },
    },
    { expanded: false, isPartial: true },
    plainTheme as Parameters<NonNullable<typeof tool.renderResult>>[2],
    { ...renderContext("c1"), args, state: sharedState, isPartial: true },
  )
  assert.match(
    callPartial.render(80).join("\n"),
    /0xgleb\/dotconfig#228 · 1 operation/,
  )

  // After final result: call preview is suppressed (replaced by result).
  const callFinal = tool.renderCall(
    args,
    plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
    { expanded: false, state: sharedState } as Parameters<
      NonNullable<typeof tool.renderCall>
    >[2],
  )
  const resultFinal = tool.renderResult(
    {
      content: [{ type: "text", text: "{}" }],
      details: {
        outcome: {
          kind: "saved",
          result: {
            kind: "saved",
            receipt: "committed",
            batchId,
            issues: [{ issue, revision: 1 }],
            changed: [
              {
                issue,
                id: taskId(1),
                revision: 1,
                fields: ["text", "status", "dependsOn"],
              },
            ],
            created: [{ issue, key: "a" as never, id: taskId(1) }],
            eventCount: 1,
          },
        },
        output: "complete",
        displayTasks: [
          {
            issue,
            task: {
              id: taskId(1),
              text: "Duplicate preview check",
              status: "todo",
            },
          },
        ],
      },
    },
    { expanded: false, isPartial: false },
    plainTheme as Parameters<NonNullable<typeof tool.renderResult>>[2],
    { ...renderContext("c1"), args, state: sharedState },
  )
  assert.deepEqual(callFinal.render(80), [])
  assert.match(resultFinal.render(80).join("\n"), /\+ Duplicate preview check/)
})

test("saved local writes keep remote failures and retry warnings visible", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "saved",
    result: {
      kind: "saved",
      receipt: "replayed",
      batchId,
      issues: [{ issue, revision: 8 }],
      changed: [{ issue, id, revision: 8, fields: ["status"] }],
      created: [],
      eventCount: 1,
    },
    projectPlacement: [{ kind: "unknown", issue, project: "personal" }],
  }
  const text = render(outcome)
  assert.match(text, /Saved locally/)
  assert.match(text, /replayed/)
  assert.match(text, /Project.*unknown/)
  assert.match(text, /do not.*(?:repeat|resubmit)/i)
  const expanded = render(outcome, { expanded: true })
  assert.match(expanded, /Saved locally/)
  assert.doesNotMatch(expanded, new RegExp(batchId))
})

test("host refusals and missing receipts identify the call without claiming a write", () => {
  assert.ok(tool.renderResult)
  for (const expanded of [false, true]) {
    for (const blocked of [true, false]) {
      const card = tool
        .renderResult(
          {
            content: [{ type: "text", text: "Project access denied" }],
            details: JSON.parse(
              blocked ? '{"blockedBeforeExecution":true}' : "{}",
            ),
          },
          { expanded, isPartial: false },
          plainTheme as Parameters<NonNullable<typeof tool.renderResult>>[2],
          {
            ...renderContext("denial", expanded),
            args: { action: "apply", issues: [issue] },
            isError: true,
          },
        )
        .render(56)
        .join("\n")
      assert.match(card, /apply.*dotconfig#228/)
      assert.match(card, blocked ? /not run/i : /unconfirmed/i)
      assert.match(card, /Project access denied/)
      assert.doesNotMatch(card, /saved|unreadable/i)
    }
  }
})

test("historical blocker-only changes retain their saved receipt without inventing a status", () => {
  const historical = JSON.parse(
    JSON.stringify({
      kind: "saved",
      result: {
        kind: "saved",
        receipt: "committed",
        batchId,
        issues: [{ issue, revision: 3 }],
        changed: [{ issue, id, revision: 3, fields: ["blocker"] }],
        created: [],
        eventCount: 1,
      },
    }),
  )
  for (const expanded of [false, true]) {
    const card = render(historical, { expanded })
    assert.match(card, /dotconfig#228/)
    assert.doesNotMatch(card, /unreadable|marked done|marked blocked/i)
  }
})

test("an edited and completed task takes one row; malformed records stay bounded", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "saved",
    result: {
      kind: "saved",
      receipt: "committed",
      batchId,
      issues: [{ issue, revision: 2 }],
      changed: [{ issue, id, revision: 2, fields: ["text", "status"] }],
      created: [],
      eventCount: 2,
    },
  }
  const displayTasks = [{ issue, task: { ...task, status: "done" as const } }]
  const compact = render(outcome, { width: 48, displayTasks })
  assert.equal(compact.split("\n").length, 5)
  assert.match(compact, /edited.*done.*Render task/)
  for (const expanded of [false, true]) {
    const bad = render(
      {
        kind: "bogus",
        raw: "payload".repeat(500),
      } as unknown as TaskExecutionOutcome,
      { expanded, width: 24 },
    )
    assert.match(bad, /unconfirmed/)
    assert.doesNotMatch(bad, /payload/)
    assert.ok(bad.split("\n").length <= 6)
  }
})

test("unknown and interrupted writes never become success summaries", () => {
  const text = render({
    kind: "unknown",
    batchId,
    requestId: "original-request",
    message: "Commit acknowledgement lost",
  })
  assert.match(text, /unknown/i)
  assert.match(text, /reconcile/i)
  assert.match(text, /do not.*retry/i)
  assert.match(
    render({ kind: "failed", code: "busy", message: "Database locked" }),
    /Database locked/,
  )
  assert.match(render({ kind: "interrupted" }), /interrupted/i)
})

test("task calls identify their action and target without dumping payloads", () => {
  assert.ok(tool.renderCall, "Task calls need a registered SDK renderer")
  const compactText = tool
    .renderCall(
      {
        action: "apply",
        issues: [issue],
        operations: [
          { op: "add", issue, key: "renderer", text: "Readable task cards" },
        ],
      },
      plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
      { expanded: false } as Parameters<NonNullable<typeof tool.renderCall>>[2],
    )
    .render(80)
    .join("\n")
  assert.match(compactText, /Updating tasks/)
  assert.match(compactText, /#228 · 1 operation/)
  assert.doesNotMatch(compactText, /"operations"/)
  const expandedText = tool
    .renderCall(
      {
        action: "apply",
        issues: [issue],
        operations: [
          { op: "add", issue, key: "renderer", text: "Readable task cards" },
        ],
      },
      plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
      { expanded: true } as Parameters<NonNullable<typeof tool.renderCall>>[2],
    )
    .render(80)
    .join("\n")
  assert.match(expandedText, /Add\s+Readable task cards/)
  assert.match(expandedText, /#228/)
  assert.doesNotMatch(expandedText, /"operations"/)
})

test("saved status changes retain names and invocation identity without changing the write receipt", async () => {
  const root = mkdtempSync(
    join(process.cwd(), ".tmp/task-renderer-tests/names-"),
  )
  const store = await Effect.runPromise(
    openSqliteTaskStore({ databasePath: join(root, "tasks.sqlite") }),
  )
  try {
    const liveTool = createTaskTool({
      store,
      contextForCall: call =>
        Effect.succeed({
          actorId: call.sessionId,
          requestId: call.toolCallId,
          now: 1000,
          cancellation: "forbidden",
        }),
      renderOutput: outcome => Effect.succeed(JSON.stringify(outcome)),
    })
    const ctx = {
      sessionManager: { getSessionId: () => "renderer-session" },
    } as Parameters<typeof liveTool.execute>[4]
    const added = await liveTool.execute(
      "add-renderer",
      {
        action: "apply",
        issues: [issue],
        operations: [
          {
            op: "add",
            issue,
            key: "named",
            text: "Explain partial Project effects",
          },
        ],
      },
      undefined,
      undefined,
      ctx,
    )
    assert.equal(added.details.outcome.kind, "saved")
    if (added.details.outcome.kind !== "saved") return
    const created = added.details.outcome.result.created[0]
    assert.ok(created)
    const saved = await liveTool.execute(
      "finish-renderer",
      {
        action: "apply",
        issues: [issue],
        operations: [
          {
            op: "status",
            target: { issue, task: { kind: "existing", id: created.id } },
            status: "done",
          },
        ],
      },
      undefined,
      undefined,
      ctx,
    )
    const beforeSnapshot = JSON.stringify(saved)
    assert.ok(liveTool.renderResult)
    const paint = (expanded: boolean, width = 100) =>
      liveTool.renderResult!(
        saved,
        { expanded, isPartial: false },
        plainTheme as Parameters<NonNullable<typeof liveTool.renderResult>>[2],
        renderContext("finish-renderer", expanded),
      )
        .render(width)
        .join("\n")
    assert.match(paint(false), /Explain partial Project effects/)
    assert.match(paint(false), /done/)
    assert.doesNotMatch(paint(true), /renderer-session|finish-renderer/)
    assert.match(paint(true), /task-details/)
    assert.match(paint(false, 40), /Explain partial/)
    // Rendering, expanding, and resizing never mutate the model-visible result.
    assert.equal(JSON.stringify(saved), beforeSnapshot)
    assert.equal(saved.details.outcome.kind, "saved")
  } finally {
    await Effect.runPromise(store.close())
    rmSync(root, { recursive: true })
  }
})

test("malformed status arguments remain readable before validation", () => {
  const renderer = tool.renderCall
  assert.ok(renderer)
  const component: unknown = Reflect.apply(renderer, undefined, [
    {
      action: "apply",
      operations: [
        {
          op: "status",
          target: { issue, task: { kind: "existing", id } },
          status: { toString: null },
        },
      ],
    },
    plainTheme,
    renderContext("malformed-status"),
  ])
  assert.ok(
    component &&
      typeof component === "object" &&
      "render" in component &&
      typeof component.render === "function",
  )
  assert.match(component.render(100).join("\n"), /incomplete/i)
})

test("compact output bounds long blockers without dropping their availability", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "page",
    page: {
      issue,
      revision: 1,
      tasks: Array.from({ length: 100 }, () => ({
        ...task,
        status: blockedStatus("Blocker detail ".repeat(8000)),
      })),
      next: null,
    },
  }
  const compact = render(outcome)
  assert.ok(compact.length < 6000)
  assert.match(compact, /blocked/i)
  assert.match(compact, /expand/i)
  assert.match(
    render(
      {
        kind: "page",
        page: {
          issue,
          revision: 1,
          tasks: [outcome.page.tasks[0]!],
          next: null,
        },
      },
      { expanded: true },
    ),
    /Blocker detail Blocker detail/,
  )
})

test("real verified pickup receipts render, while missing or mismatched evidence cannot claim success", async () => {
  const viewer = Schema.decodeUnknownSync(GitHubUserSchema)({
    id: "viewer-id",
    login: "0xgleb",
  })
  const target: IssuePickupTarget = {
    issue,
    viewer,
    issueNodeId: Schema.decodeUnknownSync(GitHubIssueNodeIdSchema)(
      "issue-node",
    ),
    itemId: Schema.decodeUnknownSync(ProjectItemIdSchema)("project-item"),
    inProgress: Schema.decodeUnknownSync(GitHubInProgressTargetSchema)({
      projectId: "project-id",
      fieldId: "status-field",
      optionId: "progress-option",
    }),
  }
  const selection = Effect.runSync(
    selectIssueAssignment({
      scope: [issue],
      coverage: "complete",
      candidates: [
        {
          issue,
          state: "open",
          priority: { kind: "number", value: 1 },
          effort: { kind: "number", value: 1 },
          eligibility: { blockers: "clear", dependencies: "clear" },
        },
      ],
    }),
  )
  const result = await Effect.runPromise(
    createIssueNextPicker({
      reader: {
        read: () =>
          Effect.succeed({
            selection,
            viewer,
            inProgress: target.inProgress,
            excludedAssignments: [],
            selected: {
              kind: "issue",
              issue,
              itemId: target.itemId,
              issueNodeId: target.issueNodeId,
              assignees: [viewer],
              status: target.inProgress.optionId,
              state: "open",
              priority: { kind: "number", value: 1 },
              effort: { kind: "number", value: 1 },
            },
          }),
      },
      pickup: {
        inspect: () =>
          Effect.succeed({
            viewer,
            issue,
            issueNodeId: target.issueNodeId,
            itemId: target.itemId,
            projectId: target.inProgress.projectId,
            state: "open",
            archived: false,
            assignees: [viewer],
            status: {
              fieldId: target.inProgress.fieldId,
              optionId: target.inProgress.optionId,
            },
          }),
        assignOwner: () => Effect.die("Already assigned"),
        setInProgress: () => Effect.die("Already in progress"),
      },
    }).next({}, { sessionId: "fixture-session", toolCallId: "fixture-pickup" }),
  )
  const valid = { kind: "issue_next", result } as const
  const verified = render(valid)
  assert.match(verified.split("\n")[0]!, /Next issue/)
  assert.match(verified, /In progress verified/)
  const malformed = JSON.parse(JSON.stringify(valid))
  malformed.result.observation.selected = null
  delete malformed.result.receipt.observed
  const text = render(malformed)
  assert.match(text, /unconfirmed/i)
  assert.doesNotMatch(text, /Picked up|In progress verified/i)
  const stale = JSON.parse(JSON.stringify(valid))
  stale.result.receipt.observed.status.optionId = "other-status"
  assert.match(render(stale), /unconfirmed/i)
})

test("renderer escapes terminal controls and bounds long Unicode task names", () => {
  const outcome: TaskExecutionOutcome = {
    kind: "page",
    page: {
      issue,
      revision: 1,
      tasks: [{ ...task, text: "界🦆".repeat(40) + "\u001b[2J" }],
      next: null,
    },
  }
  assert.doesNotMatch(render(outcome, { width: 24 }), /\u001b\[2J/)
  render(outcome, { expanded: true, width: 24 })
})

test("running task apply batch renders one enclosed, evenly padded card in compact and expanded views", () => {
  assert.equal(
    (tool as { renderShell?: string }).renderShell,
    "self",
    "task card must self-render its closed frame on the terminal background",
  )
  const batchArgs: RenderContext["args"] = {
    action: "apply",
    issues: [issue],
    operations: [
      {
        op: "edit",
        target: { issue, task: { kind: "existing", id: taskId(1) } },
        text: "Apply spacing in tests with a very long edit note that must not overflow the frame",
      },
      {
        op: "status",
        target: { issue, task: { kind: "existing", id: taskId(2) } },
        status: "done",
      },
      {
        op: "status",
        target: { issue, task: { kind: "existing", id: taskId(3) } },
        status: "done",
      },
      {
        op: "status",
        target: { issue, task: { kind: "existing", id: taskId(4) } },
        status: "doing",
      },
      {
        op: "add",
        issue,
        key: "follow_up",
        text: "Verify split-pane clipping",
      },
    ],
  }
  const startedAt = new Date(2026, 11, 14, 22, 18, 13).getTime()

  for (const width of [44, 90]) {
    const compactLines = tool.renderCall!(
      batchArgs,
      plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
      {
        expanded: false,
        argsComplete: true,
        isPartial: true,
        startedAt,
      } as unknown as Parameters<NonNullable<typeof tool.renderCall>>[2],
    ).render(width)

    assert.equal(
      compactLines.length,
      5,
      "top + blank + 1 body + blank + bottom",
    )
    assert.ok(compactLines[0]!.startsWith("╭─"))
    assert.ok(compactLines[0]!.endsWith("─╮"))
    assert.match(compactLines[0]!, /Updating tasks/)
    assert.match(compactLines[0]!, /22:18:13/)
    assert.equal(compactLines[1], `│${" ".repeat(width - 2)}│`)
    assert.ok(compactLines[2]!.startsWith("│  "))
    assert.ok(compactLines[2]!.endsWith("  │"))
    assert.match(compactLines[2]!, /0xgleb\/dotconfig#228 · 5 operations/)
    assert.equal(compactLines[3], `│${" ".repeat(width - 2)}│`)
    assert.equal(compactLines[4], `╰${"─".repeat(width - 2)}╯`)
    for (const line of compactLines) {
      assert.equal(visibleWidth(line), width)
      assert.doesNotMatch(line, /10000000-0000-4000-8000-/)
    }

    const expandedLines = tool.renderCall!(
      batchArgs,
      plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
      {
        expanded: true,
        argsComplete: true,
        isPartial: true,
        startedAt,
      } as unknown as Parameters<NonNullable<typeof tool.renderCall>>[2],
    ).render(width)

    assert.ok(expandedLines[0]!.startsWith("╭─"))
    assert.ok(expandedLines[0]!.endsWith("─╮"))
    assert.equal(expandedLines[1], `│${" ".repeat(width - 2)}│`)
    assert.match(expandedLines[2]!, /0xgleb\/dotconfig#228/)
    assert.equal(expandedLines[3], `│${" ".repeat(width - 2)}│`)
    const expandedBody = expandedLines.join("\n")
    assert.match(expandedBody, /Edit\s+Apply spacing in tests/)
    assert.match(expandedBody, /Mark done\s+2 tasks/)
    assert.doesNotMatch(expandedBody, /10000000-0000-4000-8000-/)
    for (const line of expandedLines) {
      assert.equal(visibleWidth(line), width)
    }
  }

  const streamingLines = tool.renderCall!(
    { action: "apply" },
    plainTheme as Parameters<NonNullable<typeof tool.renderCall>>[1],
    {
      expanded: false,
      argsComplete: false,
      isPartial: true,
    } as unknown as Parameters<NonNullable<typeof tool.renderCall>>[2],
  ).render(60)
  assert.ok(streamingLines[0]!.startsWith("╭─"))
  assert.doesNotMatch(streamingLines.join("\n"), /\b0 operations\b/)
  assert.doesNotMatch(streamingLines[0]!, /\d{2}:\d{2}:\d{2}/)

  const doneLines = tool.renderResult!(
    {
      content: [{ type: "text", text: "ok" }],
      details: {
        output: "complete",
        outcome: {
          kind: "saved",
          result: {
            kind: "saved",
            receipt: "committed",
            batchId,
            issues: [{ issue, revision: 2 }],
            changed: [
              { issue, id: taskId(1), revision: 2, fields: ["status"] },
            ],
            created: [],
            eventCount: 1,
          },
        },
      },
    },
    { expanded: false, isPartial: false },
    plainTheme as Parameters<NonNullable<typeof tool.renderResult>>[2],
    {
      startedAt,
      durationMs: 1200,
    } as unknown as Parameters<NonNullable<typeof tool.renderResult>>[3],
  ).render(60)
  assert.ok(doneLines[0]!.startsWith("╭─"))
  assert.match(doneLines[0]!, /1\.2s · 22:18:13/)
  assert.equal(doneLines[doneLines.length - 1], `╰${"─".repeat(58)}╯`)
  for (const line of doneLines) {
    assert.equal(visibleWidth(line), 60)
  }
})
