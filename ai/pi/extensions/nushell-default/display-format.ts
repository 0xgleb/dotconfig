import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { Effect } from "effect"
import { resolveNushellPath } from "./core.ts"

export const highlightNushellPreview = (text: string): string | undefined => {
  if (Buffer.byteLength(text) > 32_768) return undefined
  const executable = Effect.runSync(
    Effect.option(resolveNushellPath(homedir())),
  )
  if (executable._tag === "None") return undefined
  const result = spawnSync(
    executable.value,
    [
      "--no-config-file",
      "--stdin",
      "-c",
      "$in | nu-highlight | print --no-newline",
    ],
    {
      input: text,
      encoding: "utf8",
      timeout: 200,
      maxBuffer: 262_144,
      shell: false,
      killSignal: "SIGKILL",
    },
  )
  return result.status === 0 && !result.error ? result.stdout : undefined
}

const runNuten = (raw: string, width?: number): string | undefined => {
  if (Buffer.byteLength(raw) > 32_768) return undefined
  const config = join(homedir(), ".pi/agent/nuten.json")
  const run = (configPath: string) =>
    spawnSync(
      join(homedir(), ".pi/agent/bin/nuten"),
      ["format", "--config", configPath, "-"],
      {
        input: raw,
        encoding: "utf8",
        timeout: 200,
        maxBuffer: 65_536,
        shell: false,
        killSignal: "SIGKILL",
      },
    )
  const formatted = Effect.try(() => {
    if (width === undefined) return run(config)
    const settings = JSON.parse(readFileSync(config, "utf8"))
    const directory = mkdtempSync(join(tmpdir(), "pi-nuten-"))
    try {
      const path = join(directory, "nuten.json")
      writeFileSync(
        path,
        JSON.stringify({ ...settings, line_width: Math.max(1, width) }),
      )
      return run(path)
    } finally {
      rmSync(join(directory, "nuten.json"), { force: true })
      rmSync(directory, { recursive: true })
    }
  }).pipe(Effect.option, Effect.runSync)
  return formatted._tag === "Some" &&
    formatted.value.status === 0 &&
    !formatted.value.error
    ? formatted.value.stdout.trimEnd()
    : undefined
}

export const formatCommandForDisplay = (
  raw: string,
  format: (text: string, width?: number) => string | undefined = runNuten,
  width?: number,
): string => format(raw, width) || raw
