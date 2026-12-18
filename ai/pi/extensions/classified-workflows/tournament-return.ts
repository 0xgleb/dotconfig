import { existsSync, realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { validateArtifactDirectoryCreationPath } from "./artifact-provenance.ts"
import type { AgentResult } from "./core.ts"
import type { ClassifiedAgentRunner } from "./lifecycle.ts"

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
  run: ClassifiedAgentRunner,
): ClassifiedAgentRunner => {
  const id = /^Tournament: (?:generate|judge) ([a-zA-Z0-9-]{1,48})$/.exec(
    label,
  )?.[1]
  if (!id) return run
  const directory = join(root, ".tmp", `tournament-${id}`)
  const valid = () =>
    artifacts.includes(directory) &&
    validateArtifactDirectoryCreationPath(directory, root).ok &&
    realpathSync(directory) ===
      join(realpathSync(root), ".tmp", `tournament-${id}`)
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
    try {
      if (!valid())
        return blocked("Tournament destination changed", result.usageTokens)
      writeFileSync(
        path,
        JSON.stringify({ ...result, outputCharacters: result.output.length }),
        { flag: "wx", mode: 0o600, flush: true },
      )
      return result
    } catch {
      return blocked(
        "Could not persist classified tournament return",
        result.usageTokens,
      )
    }
  }
}
