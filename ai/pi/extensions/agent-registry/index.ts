import { createHash } from "node:crypto"
import { homedir } from "node:os"
import {
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent"
import { Text } from "@earendil-works/pi-tui"
import { Type } from "typebox"
import { Cause, Effect, Either, Option, Runtime, Schema } from "effect"
import {
  AGENT_ROLES,
  decodeAgentRole,
  type AgentRole,
} from "../shared/agent-role.ts"
import { isContinuationPaused } from "../shared/continuation-pause.ts"
import {
  REGISTRY_IDENTITY_REQUEST_EVENT,
  REGISTRY_INTENT_REQUEST_EVENT,
} from "../shared/registry-intent-events.ts"
import {
  latestRuntimeVersion,
  MANAGED_CONFIG_GENERATION,
  piHostRuntimeVersions,
  registerRuntimeVersion,
  RUNTIME_VERSION_REQUEST_EVENT,
  type RuntimeVersionReporter,
} from "../shared/runtime-version.ts"
import { makeSqliteRegistryStore } from "./sqlite-store.ts"
import { runtimeAgentId } from "./runtime-identity.ts"
import { sessionTokenUsage } from "./usage.ts"
import { registryStateRoot } from "./paths.ts"
import { registryOverviewText } from "./presentation.ts"
import {
  RegistryError,
  registrySyncNotification,
  runRegistryEffect,
  type AgentIdentity,
  type Lease,
  type RegistrySnapshot,
} from "./registry.ts"

import { registryListingResult } from "./listing.ts"

const staleLeaseReleaseSchema = Schema.parseJson(
  Schema.Struct({
    confirmation: Schema.Literal("release this stale lease only"),
    leaseId: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
    ownerId: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
    role: Schema.String.pipe(Schema.minLength(1), Schema.maxLength(128)),
  }),
)

const SYNC_MS = 5_000
const LEASE_TTL_MS = 90_000
const STATUS_KEY = "agent-registry"
const MESSAGE_TYPE = "agent-registry.message"
interface RegistryToolRequest {
  readonly action: "list" | "clear" | "claim" | "release"
  readonly project?: string
  readonly role?: AgentRole
  readonly mode?: "task" | "operational"
  readonly limit?: number
  readonly offset?: number
  readonly includeSelection?: boolean
  readonly text?: string
}

type AgentRegistryToolRequest = RegistryToolRequest

const policyDigest: (ctx: ExtensionContext) => string = ctx =>
  createHash("sha256").update(ctx.getSystemPrompt()).digest("hex")

const sessionIdentity: (
  ctx: ExtensionContext,
  runtimeVersions: Readonly<Record<string, string>>,
) => AgentIdentity = (ctx, runtimeVersions) => ({
  id: runtimeAgentId(ctx.sessionManager.getSessionId(), process.pid),
  pid: process.pid,
  ...(ctx.model ? { model: `${ctx.model.provider}/${ctx.model.id}` } : {}),
  runtimeVersions,
})

const registryFailureFrom = (error: unknown): RegistryError | undefined => {
  if (error instanceof RegistryError) return error
  if (!Runtime.isFiberFailure(error)) return undefined
  const failure = Option.getOrUndefined(
    Cause.failureOption(error[Runtime.FiberFailureCauseId]),
  )
  return failure instanceof RegistryError ? failure : undefined
}

const safeErrorMessage: (error: unknown) => string = error => {
  const failure = registryFailureFrom(error)
  return failure
    ? `${failure.code}: ${failure.message}`
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .slice(0, 240)
    : "Agent registry operation failed"
}

const requireText = (
  label: string,
  value: string | undefined,
): Effect.Effect<string, RegistryError> => {
  const trimmed = value?.trim()
  return trimmed
    ? Effect.succeed(trimmed)
    : Effect.fail(
        new RegistryError({
          code: "invalid_input",
          message: `${label} required`,
        }),
      )
}

const registryExtension: (pi: ExtensionAPI) => void = pi => {
  registerRuntimeVersion(pi, "agent-registry", "2026.12.15.1")
  pi.registerMessageRenderer(MESSAGE_TYPE, (message, options, theme) => {
    return new Text(
      `${theme.fg("customMessageLabel", "[registry]")}\n${message.content}`,
      options.outputPad,
      0,
    )
  })
  const runtimeVersions = (): Readonly<Record<string, string>> => {
    const versions: Record<string, string> = {
      "config-generation": MANAGED_CONFIG_GENERATION,
      ...piHostRuntimeVersions(process.argv[1]),
    }
    const report: RuntimeVersionReporter = (component, version) => {
      versions[component] = latestRuntimeVersion(versions[component], version)
    }
    pi.events.emit(RUNTIME_VERSION_REQUEST_EVENT, report)
    return Object.fromEntries(
      Object.entries(versions).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    )
  }
  const identity = (ctx: ExtensionContext): AgentIdentity =>
    sessionIdentity(ctx, runtimeVersions())
  const store = makeSqliteRegistryStore(
    registryStateRoot(process.env.XDG_STATE_HOME, homedir()),
  )
  let timer: ReturnType<typeof setInterval> | undefined
  let sessionPolicyDigest: string | undefined
  let syncing = false
  let lifecycleEpoch = 0
  let activeLifecycleEpoch: number | undefined
  let latestCtx: ExtensionContext | undefined
  let latestSnapshot: RegistrySnapshot | undefined
  let registryFailureActive = false
  const run = <T>(operation: Effect.Effect<T, RegistryError>): Promise<T> =>
    runRegistryEffect(operation)
  const currentPolicyDigest = (ctx: ExtensionContext): string =>
    sessionPolicyDigest ?? policyDigest(ctx)

  const resolveRuntimeAgentId = (requestedAgentId: string): string => {
    const ctx = latestCtx
    return ctx && requestedAgentId === ctx.sessionManager.getSessionId()
      ? identity(ctx).id
      : requestedAgentId
  }

  pi.events.on(REGISTRY_INTENT_REQUEST_EVENT, (payload: unknown) => {
    if (
      !latestSnapshot ||
      typeof payload !== "object" ||
      payload === null ||
      !("agentId" in payload) ||
      typeof payload.agentId !== "string" ||
      !("report" in payload) ||
      typeof payload.report !== "function"
    ) {
      return
    }
    const agentId = resolveRuntimeAgentId(payload.agentId)
    const leases = latestSnapshot.leases.filter(
      lease => lease.owner.id === agentId,
    )
    for (const lease of leases) {
      payload.report(
        `Trusted live registry assignment: ${lease.project}/${lease.role} (${lease.mode}, ${lease.status})`,
      )
    }
  })

  pi.events.on(REGISTRY_IDENTITY_REQUEST_EVENT, (payload: unknown) => {
    if (
      !latestSnapshot ||
      typeof payload !== "object" ||
      payload === null ||
      !("agentId" in payload) ||
      typeof payload.agentId !== "string" ||
      !("report" in payload) ||
      typeof payload.report !== "function"
    )
      return
    const agentId = resolveRuntimeAgentId(payload.agentId)
    for (const lease of latestSnapshot.leases.filter(
      lease => lease.owner.id === agentId && lease.status === "active",
    ))
      payload.report({ role: lease.role, mode: lease.mode })
  })

  const ownedLeases = (
    snapshot: RegistrySnapshot,
    agentId: string,
  ): readonly Lease[] =>
    snapshot.leases.filter(({ owner }) => owner.id === agentId)

  const render = (ctx: ExtensionContext, snapshot: RegistrySnapshot) => {
    const owned = ownedLeases(snapshot, identity(ctx).id).length
    ctx.ui.setStatus(STATUS_KEY, owned > 0 ? `roles:${owned}` : undefined)
    if (ctx.hasUI) ctx.ui.setWidget(STATUS_KEY, undefined)
  }

  const sync = async (
    ctx: ExtensionContext,
    expectedEpoch = activeLifecycleEpoch,
  ) => {
    if (
      syncing ||
      expectedEpoch === undefined ||
      expectedEpoch !== activeLifecycleEpoch ||
      ctx !== latestCtx
    )
      return
    syncing = true
    const now = Date.now()
    const agent = identity(ctx)
    const digest = currentPolicyDigest(ctx)
    try {
      await run(
        store.heartbeatAgent({
          agent,
          cwd: ctx.cwd,
          label: pi.getSessionName() ?? ctx.cwd.split("/").at(-1) ?? "Pi agent",
          usage: sessionTokenUsage(ctx.sessionManager.getBranch()),
          now,
          ttlMs: LEASE_TTL_MS,
        }),
      )
      if (expectedEpoch !== activeLifecycleEpoch || ctx !== latestCtx) return
      let snapshot = await run(store.snapshot(now))
      if (expectedEpoch !== activeLifecycleEpoch || ctx !== latestCtx) return
      for (const lease of ownedLeases(snapshot, agent.id)) {
        const paused = isContinuationPaused(ctx.sessionManager.getBranch())
        const operation: Effect.Effect<Lease | void, RegistryError> =
          paused && lease.status === "active"
            ? store.pause({ leaseId: lease.id, agentId: agent.id, now })
            : !paused && lease.status === "paused"
              ? store.resume({
                  leaseId: lease.id,
                  agentId: agent.id,
                  policyDigest: digest,
                  ...(agent.runtimeVersions
                    ? { runtimeVersions: agent.runtimeVersions }
                    : {}),
                  now,
                  ttlMs: LEASE_TTL_MS,
                })
              : !paused && lease.status === "active"
                ? store.heartbeat({
                    leaseId: lease.id,
                    agentId: agent.id,
                    policyDigest: digest,
                    ...(agent.runtimeVersions
                      ? { runtimeVersions: agent.runtimeVersions }
                      : {}),
                    now,
                    ttlMs: LEASE_TTL_MS,
                  })
                : Effect.void
        await run(
          operation.pipe(
            Effect.catchIf(
              error => error.code === "stale_lease",
              () => Effect.void,
            ),
          ),
        )
        if (expectedEpoch !== activeLifecycleEpoch || ctx !== latestCtx) return
      }

      snapshot = await run(store.snapshot(now))
      if (expectedEpoch !== activeLifecycleEpoch || ctx !== latestCtx) return
      latestSnapshot = snapshot
      render(ctx, snapshot)
      const recoveryNotification = registrySyncNotification(
        registryFailureActive,
      )
      registryFailureActive = false
      ctx.ui.setStatus("agent-registry-error", undefined)
      if (recoveryNotification) ctx.ui.notify(recoveryNotification, "info")
    } catch (error) {
      if (expectedEpoch !== activeLifecycleEpoch || ctx !== latestCtx) return
      const message = safeErrorMessage(error)
      const failure = registryFailureFrom(error)
      ctx.ui.setStatus(
        "agent-registry-error",
        `registry:${failure?.code ?? "error"}`,
      )
      const failureNotification = registrySyncNotification(
        registryFailureActive,
        message,
      )
      registryFailureActive = true
      if (failureNotification) ctx.ui.notify(failureNotification, "error")
    } finally {
      syncing = false
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    const epoch = ++lifecycleEpoch
    activeLifecycleEpoch = epoch
    if (timer) clearInterval(timer)
    latestCtx = ctx
    registryFailureActive = false
    sessionPolicyDigest = policyDigest(ctx)
    if (epoch !== activeLifecycleEpoch) return
    await sync(ctx, epoch)
    if (epoch !== activeLifecycleEpoch) return
    timer = setInterval(() => void sync(ctx, epoch), SYNC_MS)
    timer.unref?.()
  })

  pi.on("agent_settled", async (_event, ctx) => {
    const epoch = activeLifecycleEpoch
    if (ctx !== latestCtx || epoch === undefined) return
    await sync(ctx, epoch)
  })

  const showRegistry = async (ctx: ExtensionContext) => {
    const now = Date.now()
    const snapshot = await run(store.snapshot(now))
    pi.sendMessage({
      customType: MESSAGE_TYPE,
      content: registryOverviewText(snapshot, identity(ctx).id, now),
      display: true,
    })
  }

  pi.on("input", async (event, ctx) => {
    const trimmed = event.text.trim()
    if (trimmed === "/agents") {
      await showRegistry(ctx)
      return { action: "handled" }
    }
    queueMicrotask(() => void sync(ctx))
  })

  pi.on("before_agent_start", async (event, ctx) => {
    const snapshot = await run(store.snapshot(Date.now())).catch(
      () => undefined,
    )
    if (!snapshot) return
    const leases = ownedLeases(snapshot, identity(ctx).id)
    if (leases.length === 0) return
    const content = `Registry roles owned by this session:\n${leases
      .map(
        lease =>
          `- ${lease.project}/${lease.role}: ${lease.mode}, ${lease.status}`,
      )
      .join("\n")}\nRole ownership records assignment only.`
    return { systemPrompt: `${event.systemPrompt}\n\n${content}` }
  })

  pi.on("session_shutdown", async (event, ctx) => {
    latestCtx = undefined
    lifecycleEpoch += 1
    activeLifecycleEpoch = undefined
    if (timer) clearInterval(timer)
    timer = undefined
    sessionPolicyDigest = undefined
    registryFailureActive = false
    ctx.ui.setStatus(STATUS_KEY, undefined)
    ctx.ui.setStatus("agent-registry-error", undefined)
    ctx.ui.setWidget(STATUS_KEY, undefined)
    try {
      if (event.reason === "reload") return
      const agent = identity(ctx)
      const snapshot = await run(store.snapshot(Date.now())).catch(
        () => undefined,
      )
      if (!snapshot) return
      for (const lease of ownedLeases(snapshot, agent.id)) {
        await run(
          store.release({
            leaseId: lease.id,
            agentId: agent.id,
            now: Date.now(),
          }),
        ).catch(() => undefined)
      }
    } finally {
      store.close()
    }
  })

  pi.registerCommand("agents", {
    description: "Show local Pi agent role leases",
    async handler(_args, ctx) {
      await showRegistry(ctx)
    },
  })

  pi.registerTool({
    name: "agent_registry",
    label: "Agent registry",
    description:
      "Discover local agents and manage project role leases. List filters by project and role; limit 1-20, offset from zero. Use includeSelection for exact session identities. Roles grant no authority.",
    promptSnippet:
      "Discover local Pi workers and role ownership. Read-only managers may only list agents and roles.",
    promptGuidelines: [
      "Registry ownership never grants tools or production authority; constrained project tools and loaded instructions remain authoritative.",
      "Use action=clear only after an explicit user request, with an explicit preserved project and the exact confirmation text required by the tool.",
      'For owner-requested removal of one paused or expired unsupported-role lease, use action=release with explicit project and JSON text containing confirmation="release this stale lease only", leaseId, ownerId and historical role. Never use this repair mode for ordinary role release.',
    ],
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal("list"),
        Type.Literal("clear"),
        Type.Literal("claim"),
        Type.Literal("release"),
      ]),
      project: Type.Optional(Type.String()),
      role: Type.Optional(
        Type.Union(AGENT_ROLES.map(role => Type.Literal(role))),
      ),
      mode: Type.Optional(
        Type.Union([Type.Literal("task"), Type.Literal("operational")]),
      ),
      includeSelection: Type.Optional(Type.Boolean()),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
      offset: Type.Optional(
        Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
      ),
      text: Type.Optional(Type.String()),
    }),
    renderResult(result, { isPartial }, theme) {
      if (isPartial)
        return new Text(theme.fg("muted", "Updating registry…"), 0, 0)
      const output = result.content
        .flatMap(part => (part.type === "text" ? [part.text] : []))
        .join("\n")
      return new Text(theme.fg("toolOutput", output), 0, 0)
    },
    async execute(
      _toolCallId,
      request: AgentRegistryToolRequest,
      _signal,
      _onUpdate,
      ctx,
    ) {
      const now = Date.now()
      const agent = identity(ctx)
      const project = request.project?.trim() || ctx.cwd
      try {
        if ("role" in request && request.role !== undefined) {
          const decodedRole = decodeAgentRole(request.role)

          if (Either.isLeft(decodedRole))
            return await run(
              Effect.fail(
                new RegistryError({
                  code: "invalid_input",
                  message: decodedRole.left.message,
                }),
              ),
            )
        }

        if (request.action === "clear") {
          const preservedProject = await run(
            requireText("project", request.project),
          )
          if (
            request.text?.trim() !==
            "clear all registry state except preserved project"
          )
            await run(
              Effect.fail(
                new RegistryError({
                  code: "invalid_input",
                  message: "exact clear confirmation required",
                }),
              ),
            )
          const cleared = await run(
            store.clearExceptProject({ preservedProject, now }),
          )
          await sync(ctx)
          return {
            content: [
              {
                type: "text",
                text: `Cleared ${cleared.agents} agents and ${cleared.leases} leases outside ${preservedProject}`,
              },
            ],
            details: { outcome: "cleared", preservedProject, cleared },
          }
        }

        if (request.action === "list") {
          const snapshot = await run(store.snapshot(now))
          return await run(
            registryListingResult(
              snapshot,
              { ...request, action: request.action },
              agent.id,
              now,
            ),
          )
        }

        if (request.action === "claim") {
          const role = await run(requireText("role", request.role))
          const result = await run(
            store.claim({
              agent,
              project,
              role,
              mode: request.mode ?? "task",
              policyDigest: currentPolicyDigest(ctx),
              now,
              ttlMs: LEASE_TTL_MS,
            }),
          )
          await sync(ctx)
          return {
            content: [
              {
                type: "text",
                text:
                  result.outcome === "claimed"
                    ? `Claimed ${project}/${role}`
                    : `${project}/${role} is owned by ${result.lease.owner.id}`,
              },
            ],
            details: { outcome: result.outcome, lease: result.lease },
          }
        }

        if (request.action === "release" && request.text !== undefined) {
          const project = await run(requireText("project", request.project))
          const confirmed = await run(
            Schema.decodeUnknown(staleLeaseReleaseSchema)(request.text).pipe(
              Effect.mapError(
                () =>
                  new RegistryError({
                    code: "invalid_input",
                    message:
                      "exact stale lease identity and confirmation required",
                  }),
              ),
            ),
          )
          await run(store.releaseStale({ ...confirmed, project, now }))
          await sync(ctx)
          return {
            content: [
              {
                type: "text",
                text: `Released stale lease ${confirmed.leaseId} from ${project}`,
              },
            ],
            details: {
              outcome: "released_stale",
              leaseId: confirmed.leaseId,
              project,
            },
          }
        }

        if (request.action === "release") {
          const role = await run(requireText("role", request.role))
          const snapshot = await run(store.snapshot(now))
          const lease = ownedLeases(snapshot, agent.id).find(
            candidate =>
              candidate.project === project && candidate.role === role,
          )
          if (!lease)
            return await run(
              Effect.fail(
                new RegistryError({
                  code: "stale_lease",
                  message: "this session does not own the requested role",
                }),
              ),
            )
          await run(
            store.release({ leaseId: lease.id, agentId: agent.id, now }),
          )
          await sync(ctx)
          return {
            content: [
              { type: "text", text: `Released ${lease.project}/${lease.role}` },
            ],
            details: { outcome: "released", lease },
          }
        }

        return await run(
          Effect.fail(
            new RegistryError({
              code: "invalid_input",
              message: "unsupported registry action",
            }),
          ),
        )
      } catch (error) {
        const message = safeErrorMessage(error)
        return {
          content: [{ type: "text", text: message }],
          details: { outcome: "error", action: request.action, error: message },
        }
      }
    },
  })
}

export default registryExtension
