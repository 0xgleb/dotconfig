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
import type { AgentResult, WorkflowDependencies } from "./core.ts"

type WorkflowAgentRunner = WorkflowDependencies["runAgent"]

const blocked = (reason: string, usageTokens = 0): AgentResult => ({
  status: "blocked",
  reason,
  usageTokens,
  output: "",
})

export const retainTournamentReturns = (
  label: string,
  root: string,
  artifacts: readonly string[],
  run: WorkflowAgentRunner,
): WorkflowAgentRunner => {
  const id = /^Tournament: (?:generate|judge) ([a-zA-Z0-9-]{1,48})$/.exec(
    label,
  )?.[1]
  if (!id) return run
  const directory = join(root, ".tmp", `tournament-${id}`)
  const valid = () => {
    const resolved = realpathSync(directory)
    return (
      (artifacts.includes(directory) || artifacts.includes(resolved)) &&
      validateArtifactDirectoryCreationPath(directory, root).ok &&
      resolved === join(realpathSync(root), ".tmp", `tournament-${id}`)
    )
  }
  return async (request, ...args) => {
    const tag = /^Reference ([a-zA-Z0-9-]{1,64}): /.exec(request.task)?.[1]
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

    const result = await run(request, ...args)
    if (result.status !== "completed") return result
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
}
