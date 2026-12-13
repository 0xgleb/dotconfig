import { basename } from "node:path"
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { Effect, Either } from "effect"
import { BRIDGE_AGENT_TTL_MS } from "../remote-control/protocol.ts"
import type { RemoteBridgeStore } from "../remote-control/sqlite-store.ts"
import {
  createTelegramQuestionRelay,
  loadTelegramQuestionTransport,
} from "../remote-control/telegram-question-delivery.ts"
import { getManagerBinding } from "../shared/manager-binding.ts"
import {
  decodeUserQuestionStateSnapshot,
  QUESTION_REMOTE_RESOLUTION_EVENT,
  QUESTION_STATE_EVENT,
  type UserQuestionStateSnapshot,
} from "../shared/question-events.ts"

const POLL_MS = 2_000
const STATUS = "telegram-questions"

export const registerTelegramQuestionSession = (
  pi: ExtensionAPI,
  store: RemoteBridgeStore,
  loadTransport = loadTelegramQuestionTransport,
) => {
  let session: { context: ExtensionContext; stop: () => void } | undefined
  let snapshot: UserQuestionStateSnapshot | undefined

  pi.events.on(QUESTION_STATE_EVENT, data => {
    const decoded = decodeUserQuestionStateSnapshot(data)
    if (Either.isRight(decoded)) snapshot = decoded.right
  })

  pi.on("session_start", (_event, context) => {
    session?.stop()
    const agentId = context.sessionManager.getSessionId()
    let active = true
    let syncing = false
    let published: typeof snapshot
    let relay: ReturnType<typeof createTelegramQuestionRelay> | undefined

    const status = (message: string | undefined) => {
      if (active) context.ui.setStatus(STATUS, message)
    }
    const isCurrent = () =>
      active && context.sessionManager.getSessionId() === agentId
    const poll = async () => {
      if (!isCurrent() || syncing) return
      syncing = true
      try {
        const current = snapshot
        const binding = getManagerBinding(pi, context)
        const isManager =
          Either.isRight(binding) && binding.right.role !== "worker"
        if (
          !isManager &&
          !current?.questions.length &&
          !published?.questions.length
        )
          return
        const now = Date.now()
        await Effect.runPromise(
          store.heartbeatAgent({
            id: agentId,
            label: basename(context.cwd) || "Pi",
            cwd: context.cwd,
            accepting: false,
            workDelivery: "monitor-only",
            now,
            ttlMs: BRIDGE_AGENT_TTL_MS,
          }),
        )
        if (!isCurrent()) return
        if (current && current !== published) {
          await Effect.runPromise(
            store.syncQuestions({ agentId, questions: current.questions, now }),
          )
          published = current
        }
        if (!isCurrent()) return
        const resolution = await Effect.runPromise(
          store.takeQuestionResolution({ agentId, now }),
        )
        if (!isCurrent()) return
        if (resolution)
          pi.events.emit(QUESTION_REMOTE_RESOLUTION_EVENT, {
            id: resolution.questionId,
            answer: resolution.answer,
          })
        if (relay && Either.isRight(binding))
          void relay
            .drain(isManager ? undefined : agentId)
            .catch(() => status("Question delivery unavailable"))
      } catch {
        status("Question sync unavailable")
      } finally {
        syncing = false
      }
    }

    const timer = setInterval(() => void poll(), POLL_MS)
    timer.unref()
    session = {
      context,
      stop() {
        active = false
        clearInterval(timer)
        relay?.close()
        context.ui.setStatus(STATUS, undefined)
      },
    }
    // Any instance may receive a bound reply. Workers send only their own
    // cards; the shared reservation fences a concurrent manager send.
    void loadTransport()
      .then(transport => {
        if (!isCurrent() || !transport) return
        relay = createTelegramQuestionRelay(store, transport, status)
        void poll()
      })
      .catch(() => status("Question transport unavailable"))
    void poll()
  })

  pi.on("session_shutdown", (_event, context) => {
    if (
      !session ||
      session.context.sessionManager.getSessionId() !==
        context.sessionManager.getSessionId()
    )
      return
    session.stop()
    session = undefined
    snapshot = undefined
  })
}
