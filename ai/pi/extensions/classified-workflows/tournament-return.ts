import { randomUUID } from "node:crypto"
import {
  existsSync,
  linkSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import { validateArtifactDirectoryCreationPath } from "./artifact-provenance.ts"
import type { AgentRequest, AgentResult, WorkflowDependencies } from "./core.ts"
import type { ClassifiedAgentRunner } from "./lifecycle.ts"

type WorkflowAgentRunner = WorkflowDependencies["runAgent"]

const blocked = (reason: string, usageTokens = 0): AgentResult => ({
  status: "blocked",
  reason,
  usageTokens,
  output: "",
})

export interface TournamentReturnHooks {
  readonly guardRunner: (run: ClassifiedAgentRunner) => ClassifiedAgentRunner
  readonly persistNormalizedResult: (
    request: AgentRequest,
    result: AgentResult,
  ) => AgentResult
}

const jobTag = (request: AgentRequest): string | undefined =>
  /^Reference ([a-zA-Z0-9-]{1,64}): /.exec(request.task)?.[1]

export const createTournamentReturnHooks = (
  label: string,
  root: string,
  artifacts: readonly string[],
): TournamentReturnHooks | undefined => {
  const id = /^Tournament: (?:generate|judge) ([a-zA-Z0-9-]{1,48})$/.exec(
    label,
  )?.[1]
  if (!id) return undefined
  const directory = join(root, ".tmp", `tournament-${id}`)
  const valid = () => {
    const resolved = realpathSync(directory)
    return (
      (artifacts.includes(directory) || artifacts.includes(resolved)) &&
      validateArtifactDirectoryCreationPath(directory, root).ok &&
      resolved === join(realpathSync(root), ".tmp", `tournament-${id}`)
    )
  }

  const checkBeforeRun = (request: AgentRequest): AgentResult | undefined => {
    const tag = jobTag(request)
    if (!tag) return blocked("Missing tournament job tag")
    const path = join(directory, `return-${tag}.json`)
    try {
      if (!valid()) return blocked("Invalid tournament artifact directory")
      if (existsSync(path))
        return blocked(
          "Tournament return already exists; recover before retrying",
        )
    } catch {
      return blocked("Tournament directory unavailable")
    }
    return undefined
  }

  const persistNormalizedResult = (
    request: AgentRequest,
    result: AgentResult,
  ): AgentResult => {
    if (result.status !== "completed") return result
    const tag = jobTag(request)
    if (!tag) return blocked("Missing tournament job tag", result.usageTokens)
    const path = join(directory, `return-${tag}.json`)
    const tempPath = join(directory, `.return-${tag}.${randomUUID()}.tmp`)
    try {
      if (!valid())
        return blocked("Tournament destination changed", result.usageTokens)
      writeFileSync(
        tempPath,
        JSON.stringify({ ...result, outputCharacters: result.output.length }),
        { flag: "wx", mode: 0o600, flush: true },
      )
      linkSync(tempPath, path)
      return result
    } catch {
      return blocked(
        "Could not persist classified tournament return",
        result.usageTokens,
      )
    } finally {
      try {
        unlinkSync(tempPath)
      } catch {
        // Ignore missing temp file when write failed before creation.
      }
    }
  }

  return {
    guardRunner:
      run =>
      async (request, ...args) =>
        checkBeforeRun(request) ?? run(request, ...args),
    persistNormalizedResult,
  }
}

export const retainTournamentReturns = (
  label: string,
  root: string,
  artifacts: readonly string[],
  run: WorkflowAgentRunner,
): WorkflowAgentRunner => {
  const hooks = createTournamentReturnHooks(label, root, artifacts)
  if (!hooks) return run
  const guarded = hooks.guardRunner(
    (request, signal, tokenLimit, _onProg, onUsage) =>
      run(request, signal as AbortSignal, tokenLimit as number, onUsage),
  )
  return async (request, signal, tokenLimit, onUsage) =>
    hooks.persistNormalizedResult(
      request,
      await guarded(request, signal, tokenLimit, undefined, onUsage),
    )
}
