import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { homedir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { Effect, Either } from "effect"
import { identifiedAgentLabel } from "./agent-identity.ts"
import { MAX_REMOTE_ANSWER_CHARACTERS } from "./protocol.ts"
import { questionCardHtml } from "./question-card.ts"
import type { RemoteBridgeStore } from "./sqlite-store.ts"

type Verdict = "consume" | "pass"
type ViewResult =
  | {
      readonly ok: true
      readonly value: {
        readonly target: { readonly chatId: number }
        readonly messageIds: readonly number[]
      }
    }
  | { readonly ok: false; readonly reason: string; readonly partial?: unknown }

export interface TelegramQuestionTransport {
  readonly sendTelegramView: (
    view: { readonly text: string; readonly parseMode: "html" },
    options: { readonly scope: { readonly kind: "instance" } },
  ) => Promise<ViewResult>
  readonly registerTelegramUpdateHandler: (
    handler: (
      update: unknown,
      execution?: { readonly assertCurrent: () => void },
    ) => Promise<Verdict>,
  ) => () => void
}

export const loadTelegramQuestionTransport = async (): Promise<
  TelegramQuestionTransport | undefined
> => {
  const agentDir =
    process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent")
  const managed = join(agentDir, "packages", "pi-telegram", "package.json")
  const resolve = createRequire(
    existsSync(managed) ? managed : join(agentDir, "npm", "package.json"),
  ).resolve
  try {
    const [delivery, updates] = await Promise.all(
      ["delivery", "updates"].map(
        name =>
          import(pathToFileURL(resolve(`@llblab/pi-telegram/${name}`)).href),
      ),
    )
    return typeof delivery?.sendTelegramView === "function" &&
      typeof updates?.registerTelegramUpdateHandler === "function"
      ? {
          sendTelegramView: delivery.sendTelegramView,
          registerTelegramUpdateHandler: updates.registerTelegramUpdateHandler,
        }
      : undefined
  } catch {
    return undefined
  }
}

const record = (
  value: unknown,
): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null
    ? (value as Readonly<Record<string, unknown>>)
    : undefined

const positiveId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0

const ownerReply = (update: unknown) => {
  const message = record(record(update)?.message)
  const chat = record(message?.chat)
  const sender = record(message?.from)
  const previous = record(message?.reply_to_message)
  if (
    chat?.type !== "private" ||
    !positiveId(chat.id) ||
    sender?.id !== chat.id ||
    sender.is_bot !== false ||
    !positiveId(previous?.message_id) ||
    typeof message?.text !== "string"
  )
    return undefined
  const answer = message.text.trim()
  if (
    !answer ||
    answer.length > MAX_REMOTE_ANSWER_CHARACTERS ||
    answer.startsWith("/")
  )
    return undefined
  return { chatId: chat.id, messageId: previous.message_id, answer }
}

const unissued = (reason: string) =>
  reason === "runtime-unavailable" ||
  reason === "target-unavailable" ||
  reason === "target-unauthorized" ||
  reason === "invalid-view"

export const createTelegramQuestionRelay = (
  store: RemoteBridgeStore,
  transport: TelegramQuestionTransport,
  status: (message: string | undefined) => void,
  clock = Date.now,
) => {
  let open = true
  let draining = false
  let nextAttempt = 0
  const unregister = transport.registerTelegramUpdateHandler(
    async (update, execution) => {
      const reply = ownerReply(update)
      if (!open || !execution || !reply) return "pass"
      execution.assertCurrent()
      const result = await Effect.runPromise(
        Effect.either(store.answerTelegramQuestion({ ...reply, now: clock() })),
      )
      if (Either.isRight(result) || result.left.code === "invalid_transition")
        return "consume"
      if (result.left.code === "not_found") return "pass"
      status("Question reply unavailable")
      // Queue/storage failure is not an ordinary owner prompt.
      return "consume"
    },
  )

  return {
    close() {
      open = false
      unregister()
    },
    async drain(
      originSessionId?: string,
      role: "worker" | "manager" = "worker",
    ) {
      if (!open || draining || clock() < nextAttempt) return
      draining = true
      try {
        const now = clock()
        const questions = await Effect.runPromise(
          store.listUnrelayedQuestions(now),
        )
        if (!questions.length) return
        const agents = await Effect.runPromise(store.listAgents(now))
        const eligible =
          originSessionId === undefined
            ? questions
            : questions.filter(
                question =>
                  question.agentId === originSessionId ||
                  (role === "manager" && question.agentId.startsWith("cli:")),
              )
        for (const question of eligible.slice(0, 8)) {
          if (!open) return
          const agent = agents.find(
            candidate => candidate.id === question.agentId,
          )
          if (!agent) continue
          const key = {
            agentId: question.agentId,
            questionId: question.questionId,
          }
          if (
            !(await Effect.runPromise(
              store.reserveTelegramQuestion({ ...key, now: clock() }),
            ))
          )
            continue
          if (!open) {
            await Effect.runPromise(store.releaseTelegramQuestion(key))
            return
          }
          const result = await transport.sendTelegramView(
            {
              text: questionCardHtml(
                question,
                identifiedAgentLabel(agent, agents),
              ),
              parseMode: "html",
            },
            { scope: { kind: "instance" } },
          )
          if (!result.ok && !result.partial && unissued(result.reason)) {
            await Effect.runPromise(store.releaseTelegramQuestion(key))
            nextAttempt = clock() + 30_000
            status("Question delivery unavailable")
            return
          }
          const id =
            result.ok && result.value.messageIds.length === 1
              ? result.value.messageIds[0]
              : undefined
          if (
            !result.ok ||
            !positiveId(id) ||
            !positiveId(result.value.target.chatId)
          ) {
            // The transport may have issued a send. Keep the reservation across reloads.
            status("Question delivery unconfirmed")
            continue
          }
          await Effect.runPromise(
            store.linkTelegramQuestion({
              ...key,
              chatId: result.value.target.chatId,
              messageId: id,
              now: clock(),
            }),
          )
          status(undefined)
        }
      } finally {
        draining = false
      }
    },
  }
}
