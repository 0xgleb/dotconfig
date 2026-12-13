import type { ExtensionAPI } from "@earendil-works/pi-coding-agent"
import questions, {
  type QuestionDeliveryStatus,
  type QuestionRefreshResult,
} from "../questions/index.ts"
import { editOwnerQuestionRelay } from "../remote-control/owner-telegram.ts"
import { questionCardHtml } from "../remote-control/question-card.ts"
import { identifiedAgentLabel } from "../remote-control/agent-identity.ts"
import { homedir } from "node:os"
import { Effect, Either } from "effect"
import { makeRemoteBridgeStore } from "../remote-control/sqlite-store.ts"
import {
  remoteBridgeDatabasePath,
  telegramQuestionDatabasePath,
} from "../remote-control/paths.ts"
import { registerTelegramQuestionSession } from "./telegram-questions.ts"
import classifiedWorkflows from "./index.ts"

// A review can run two 20s critiques and two 20s revisions. Bound the job
// itself, including its queue wait, rather than the enclosing Pi session.
const QUESTION_REVIEW_MAX_MS = 90_000

export default (pi: ExtensionAPI): void => {
  classifiedWorkflows(pi)
  let open = false
  const cancellations = new Set<() => void>()
  pi.on("session_start", () => {
    open = true
  })
  pi.on("session_shutdown", () => {
    open = false
    const tracked = [...cancellations]
    cancellations.clear()
    for (const cancel of tracked) cancel()
  })
  const execution = {
    admit: () =>
      open
        ? Either.right({ deadlineAt: Date.now() + QUESTION_REVIEW_MAX_MS })
        : Either.left({
            code: "closed" as const,
            message: "Question-review session is closed.",
          }),
    track: (cancel: () => void) => {
      if (open) cancellations.add(cancel)
      else cancel()
      return () => {
        cancellations.delete(cancel)
      }
    },
  }
  const questionStore = makeRemoteBridgeStore(
    telegramQuestionDatabasePath(process.env.XDG_STATE_HOME, homedir()),
  )
  registerTelegramQuestionSession(pi, questionStore)
  const legacyStore = makeRemoteBridgeStore(
    remoteBridgeDatabasePath(process.env.XDG_STATE_HOME, homedir()),
  )
  questions(
    pi,
    execution,
    async (ids, ctx): Promise<readonly QuestionDeliveryStatus[]> => {
      const agentId = ctx.sessionManager.getSessionId()
      return Effect.runPromise(
        Effect.forEach(ids, id =>
          questionStore.isQuestionRelayed({ agentId, questionId: id }).pipe(
            Effect.flatMap(delivered =>
              delivered
                ? Effect.succeed("telegram-delivered" as const)
                : questionStore
                    .hasTelegramQuestionAttempt({ agentId, questionId: id })
                    .pipe(
                      Effect.map(attempted =>
                        attempted
                          ? ("send-unconfirmed" as const)
                          : ("not-confirmed" as const),
                      ),
                    ),
            ),
            Effect.either,
            Effect.map(result => ({
              id,
              status: Either.isLeft(result)
                ? ("unavailable" as const)
                : result.right,
            })),
          ),
        ),
      )
    },
    async (id, ctx, signal): Promise<QuestionRefreshResult> => {
      const agentId = ctx.sessionManager.getSessionId()
      const stockLink = await Effect.runPromise(
        Effect.either(
          questionStore.isQuestionRelayed({ agentId, questionId: id }),
        ),
      )
      if (Either.isRight(stockLink) && stockLink.right)
        return {
          outcome: "unavailable",
          id,
          reason:
            "The stock Telegram card was sent; presentation-only refresh is not supported by this session.",
        }
      const loaded = await Effect.runPromise(
        Effect.either(
          Effect.all({
            binding: legacyStore.getTelegramQuestionBinding({
              agentId,
              questionId: id,
            }),
            agents: legacyStore.listAgents(Date.now()),
          }),
        ),
      )
      if (Either.isLeft(loaded))
        return { outcome: "unavailable", id, reason: loaded.left.message }
      const agent = loaded.right.agents.find(agent => agent.id === agentId)
      if (
        !agent ||
        !open ||
        signal?.aborted ||
        ctx.sessionManager.getSessionId() !== agentId
      )
        return {
          outcome: "unavailable",
          id,
          reason: "Question refresh authority or session is no longer current.",
        }
      const { binding, agents } = loaded.right
      const edited = await Effect.runPromise(
        Effect.either(
          editOwnerQuestionRelay(
            {
              chatId: binding.chatId,
              messageId: binding.messageId,
              text: questionCardHtml(
                binding.question,
                identifiedAgentLabel(agent, agents),
              ),
            },
            signal,
          ),
        ),
      )
      return Either.isLeft(edited)
        ? {
            outcome: "unavailable",
            id,
            reason: edited.left.message,
            ...(edited.left.code === "refresh_not_modified"
              ? { reasonKind: "already-current" as const }
              : {}),
          }
        : { outcome: "updated", id, ...edited.right }
    },
  )
}
