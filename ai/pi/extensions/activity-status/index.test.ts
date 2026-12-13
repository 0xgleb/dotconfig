import assert from "node:assert/strict"
import test from "node:test"

import { ACTIVITY_PHASE_EVENT } from "../shared/activity-events.ts"
import activityStatus from "./index.ts"

const mountActivity = () => {
  const events = new Map<string, (event: unknown) => void>()
  const phases: string[] = []
  const statuses: (string | undefined)[] = []
  const ctx = {
    ui: {
      setWorkingIndicator: () => {},
      setWorkingMessage: (label?: string) => phases.push(label ?? ""),
      setStatus: (_key: string, label?: string) => statuses.push(label),
    },
  }
  Reflect.apply(activityStatus, undefined, [
    {
      on: (
        name: string,
        handler: (event: unknown, context: typeof ctx) => void,
      ) => events.set(name, event => handler(event, ctx)),
      events: {
        on: (name: string, handler: (event: unknown) => void) =>
          events.set(name, handler),
        emit: () => {},
      },
    },
  ])

  const emit = (name: string, event: unknown = {}) => {
    const handler = events.get(name)
    assert.ok(handler, name)
    handler(event)
  }
  emit("session_start")
  emit("agent_start")
  return { emit, phases, statuses }
}

const call = { toolCallId: "silent-tool", toolName: "bash" }

test("progress keeps ticking when a tool is first observed through an update", t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"] })
  const { emit, phases } = mountActivity()
  emit("tool_execution_update", { ...call, partialResult: { content: [] } })
  t.mock.timers.tick(1_000)
  assert.match(phases.at(-1) ?? "", / · 1s · 1 update · heartbeat$/u)
  emit("tool_execution_end", call)
})

for (const end of ["tool_execution_end", "agent_end", "session_shutdown"]) {
  test(`silent tool progress ticks and stops after ${end}`, t => {
    t.mock.timers.enable({ apis: ["Date", "setInterval"] })
    const { emit, phases, statuses } = mountActivity()
    emit("tool_execution_start", call)
    const statusCount = statuses.length

    t.mock.timers.tick(1_000)
    assert.match(phases.at(-1) ?? "", / · 1s · 0 updates · heartbeat$/u)
    assert.equal(statuses.length, statusCount)

    emit(ACTIVITY_PHASE_EVENT, {
      active: true,
      boundary: "tool-result",
      subject: "bash",
    })
    const classifierPhase = phases.at(-1)
    t.mock.timers.tick(1_000)
    assert.equal(phases.at(-1), classifierPhase)
    emit(ACTIVITY_PHASE_EVENT, { active: "false" })
    assert.equal(phases.at(-1), classifierPhase)
    emit(ACTIVITY_PHASE_EVENT, {
      active: false,
      boundary: "tool-result",
      subject: "bash",
    })
    assert.match(phases.at(-1) ?? "", / · 2s · 0 updates · heartbeat$/u)

    emit(end, call)
    const phaseCount = phases.length
    t.mock.timers.tick(2_000)
    assert.equal(phases.length, phaseCount)
  })
}
