import { basename } from "node:path"
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { Either } from "effect"
import { Type } from "typebox"
import { agentDisplayLabel } from "../remote-control/agent-identity.ts"
import {
  createReportJobs,
  REPORT_JOB_ENTRY,
  type ReportDelivery,
} from "../remote-control/report-jobs.ts"
import { telegramHtmlChunks } from "../remote-control/telegram-format.ts"
import {
  loadTelegramQuestionTransport,
  type TelegramQuestionTransport,
} from "../remote-control/telegram-question-delivery.ts"
import {
  runContentProcess,
  type ContentProcessContext,
} from "../shared/content-process.ts"
import {
  REGISTRY_IDENTITY_REQUEST_EVENT,
  type RegistryIdentityRequest,
  type RegistryRoleIdentity,
} from "../shared/registry-intent-events.ts"

type LoadSender = () => Promise<
  Pick<TelegramQuestionTransport, "sendTelegramView"> | undefined
>

export const deliverReviewedReport = async (
  text: string,
  signal: AbortSignal,
  load: LoadSender = loadTelegramQuestionTransport,
): Promise<ReportDelivery> => {
  const sender = await load()
  if (!sender)
    return { outcome: "undelivered", reason: "Telegram transport unavailable." }
  if (signal.aborted)
    return { outcome: "undelivered", reason: "Cancelled before send." }
  const result = await sender.sendTelegramView(
    { text: telegramHtmlChunks(text).join("\n"), parseMode: "html" },
    { scope: { kind: "instance" } },
  )
  if (!result.ok) {
    if (result.partial || result.reason === "commit-unknown")
      return {
        outcome: "uncertain",
        reason:
          "Telegram may have sent this report. Do not resend automatically.",
      }
    return {
      outcome: "undelivered",
      reason:
        result.reason === "runtime-unavailable"
          ? "Telegram runtime-unavailable: no active delivery runtime in this Pi session."
          : result.reason === "target-unavailable"
            ? "Telegram target-unavailable: this Pi instance has no current delivery target."
            : result.reason === "target-unauthorized"
              ? "Telegram target-unauthorized: the runtime denied this destination."
              : "Telegram rejected the report.",
    }
  }
  const { target, messageIds } = result.value
  if (
    !Number.isSafeInteger(target.chatId) ||
    target.chatId <= 0 ||
    !messageIds.length ||
    !messageIds.every(id => Number.isSafeInteger(id) && id > 0)
  )
    return {
      outcome: "uncertain",
      reason: "Missing private Telegram delivery receipt.",
    }
  return { outcome: "delivered" }
}

export const registerTelegramReports = (
  pi: ExtensionAPI,
  execution: NonNullable<ContentProcessContext["execution"]>,
  process = runContentProcess,
  deliver = deliverReviewedReport,
) => {
  let current: ExtensionContext | undefined
  const jobs = createReportJobs({
    execution,
    process,
    prepare: (kind, text, sender) =>
      kind === "stakeholder-update"
        ? text
        : `**Agent report** · \`${sender.replace(/[`<>]/gu, " ")}\`\n\n${text}`,
    deliver: (_, text, _sender, signal) => deliver(text, signal),
    persist: snapshot =>
      Either.try({
        try: () => pi.appendEntry(REPORT_JOB_ENTRY, snapshot),
        catch: () => "Report status journal unavailable.",
      }),
    present: snapshots => {
      const latest = snapshots.at(-1)
      current?.ui.setStatus(
        "telegram-reports",
        latest ? `Report · ${latest.status}` : undefined,
      )
    },
  })
  pi.on("session_start", (_, ctx) => {
    current = ctx
    const restored = jobs.restore(ctx.sessionManager.getBranch())
    if (Either.isLeft(restored)) ctx.ui.notify(restored.left, "warning")
  })
  pi.on("session_before_switch", () => {
    jobs.cancelAll()
  })
  pi.on("session_before_fork", () => {
    jobs.cancelAll()
  })
  pi.on("session_before_tree", () => {
    jobs.cancelAll()
  })
  pi.on("session_shutdown", () => {
    jobs.close()
    current = undefined
  })

  const submit =
    (kind: "owner-report" | "stakeholder-update") =>
    async (
      _id: string,
      params: { text: string; goal?: string | undefined },
      signal: AbortSignal | undefined,
      _update: unknown,
      ctx: ExtensionContext,
    ) => {
      const agentId = ctx.sessionManager.getSessionId()
      const roles: RegistryRoleIdentity[] = []
      const request: RegistryIdentityRequest = {
        agentId,
        report: role => roles.push(role),
      }
      pi.events.emit(REGISTRY_IDENTITY_REQUEST_EVENT, request)
      const sender = agentDisplayLabel(
        pi.getSessionName() ?? basename(ctx.cwd),
        roles,
      )
      const queued = jobs.submit({
        kind,
        text: params.text,
        ...(kind === "owner-report" && params.goal !== undefined
          ? { goal: params.goal }
          : {}),
        sender,
        signal,
        context: { cwd: ctx.cwd, getModel: () => ctx.model },
        isCurrent: () => current?.sessionManager.getSessionId() === agentId,
      })
      if (Either.isLeft(queued))
        return {
          isError: true,
          content: [{ type: "text" as const, text: queued.left.reason }],
          details: queued.left as {
            outcome: string
            reason?: string
            jobId?: string
          },
        }
      const { id, status } = queued.right
      return {
        content: [
          {
            type: "text" as const,
            text: `Telegram report ${id}: ${status}. Queued is not delivery evidence.`,
          },
        ],
        details: { outcome: status, jobId: id } as {
          outcome: string
          reason?: string
          jobId?: string
        },
      }
    }

  pi.registerTool({
    name: "report_owner",
    label: "Report to owner",
    description:
      "Queue an authorized owner report for internal review and Telegram delivery. Only delivered confirms sending. Inspect report_delivery for status.",
    parameters: Type.Object(
      {
        text: Type.String({ minLength: 1, maxLength: 16000 }),
        goal: Type.Optional(Type.String({ minLength: 1, maxLength: 1000 })),
      },
      { additionalProperties: false },
    ),
    execute: submit("owner-report"),
  })
  pi.registerTool({
    name: "deliver_stakeholder_update",
    label: "Deliver stakeholder update",
    description:
      "Queue an explicitly authorized, verified update for the owner to forward unchanged. Review never rewrites the text or adds an agent banner. Confirm delivered via report_delivery. Use report_owner for agent reports.",
    parameters: Type.Object(
      { text: Type.String({ minLength: 1, maxLength: 16000 }) },
      { additionalProperties: false },
    ),
    execute: submit("stakeholder-update"),
  })
  pi.registerTool({
    name: "report_delivery",
    label: "Report delivery",
    description:
      "Inspect reviewed report delivery or cancel a pending job by ID.",
    parameters: Type.Object(
      {
        action: Type.Union([Type.Literal("status"), Type.Literal("cancel")]),
        jobId: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
      },
      { additionalProperties: false },
    ),
    async execute(_, { action, jobId }) {
      if (action === "cancel" && (!jobId || !jobs.cancel(jobId)))
        return {
          isError: true,
          content: [
            { type: "text", text: "Cancellation requires an active job ID." },
          ],
          details: { jobs: [] },
        }
      const selected = jobs
        .snapshots()
        .filter(job => !jobId || job.id === jobId)
      return {
        content: [
          {
            type: "text",
            text:
              selected
                .map(
                  job =>
                    `${job.id} · ${job.status}${job.reason ? ` · ${job.reason}` : ""}`,
                )
                .join("\n") || "No report jobs.",
          },
        ],
        details: { jobs: selected },
      }
    },
  })
}
