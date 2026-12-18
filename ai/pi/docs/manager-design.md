# Pi manager: design rationale

This is a design note, not a rollout plan. The Telegram trial is
[#353](https://github.com/0xgleb/dotconfig/issues/353); it does not approve a
production migration.

## Manager and workers

- Workers own implementation. Pick the next actionable GitHub issue using the
  project's priority and effort ranking. Break the issue into concrete tasks.
  When worker mode is on and a run settles, continue with the next unfinished
  task; do not depend on the manager to nudge each turn.
- The manager is the owner's control center: inspect and steer workers, set
  priorities, find scope creep or overengineering, and surface real blockers and
  decisions. It should not redo the workers' work or start work just because a
  timer fired.
- Keep the existing worker protocol, issue state, and typed message attribution.
  Telegram is a replaceable frontend, not a new control plane.

## Always available, not always generating

- Keep the manager reachable across TUI and phone, with useful context after
  restart or compaction. Local operation is sufficient; deployment is not part
  of this phase.
- Reuse existing continuation and scheduling mechanisms. The gap is automatic
  availability and continuity, not another `/loop`. A health check need not call
  a model. A worker event or an explicitly requested check can wake it.
- Keep authoritative state in the existing issue and worker records. Summaries
  should carry forward decisions, constraints, open work, and what was already
  communicated; a summary is not evidence that a task ran or a message arrived.

## Conversation and trust

- Direct input from the paired owner's Telegram account has the same authority
  as direct owner input in the TUI. Preserve that provenance at dispatch. Worker
  comms are labeled and lower authority; attending to a report is not treating
  it as an owner command. Forwarded material is context, not authorization.
- The TUI should remain the full inspection surface. Phone history is its own
  surface: do not assume that the owner saw a local-only answer, tool result, or
  internal update. Ground follow-ups in what was actually delivered to the phone
  and in the message being replied to.
- Keep mobile output intentional rather than mirroring all background activity.
  Expose the selected model and thinking level, allow the owner to change them,
  and make background activity inspectable: what triggered it, what it did, and
  what it spent. No unsolicited recurring model work.
- Voice notes are useful. Live voice is a reference for the ease of use the
  owner likes in ChatGPT Dot, not a requirement to build live calling now.

## Adoption bar

Prefer a maintained off-the-shelf component over extending the custom
integration one missing feature at a time. Keep the existing manager and worker
protocol unless a replacement preserves the important behavior. Trial an
individual package, not a new agent stack. A small supported adapter may be
worth it; a fork or parallel transport is not a quick win.

The llblab trial should establish shared session behavior, mobile model and
thinking controls, reconnect, owner versus worker attribution, an exact worker
question round-trip, and what the bot forwards from local and autonomous turns.
The current
[outbound docs](https://github.com/llblab/pi-telegram/blob/main/docs/outbound.md)
describe forwarding local and autonomous assistant output without an opt-out.
Record whether that policy is acceptable before making any cutover decision.
