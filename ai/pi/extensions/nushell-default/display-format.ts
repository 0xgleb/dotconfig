import { execFile, spawnSync } from "node:child_process"
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises"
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

const runPreviewProcess = (
  executable: string,
  args: string[],
  input: string,
  maxBuffer: number,
): Promise<string | undefined> =>
  new Promise(resolve => {
    const child = execFile(
      executable,
      args,
      { encoding: "utf8", timeout: 200, maxBuffer, killSignal: "SIGKILL" },
      (error, stdout) => resolve(error ? undefined : stdout),
    )
    child.stdin?.on("error", () => undefined)
    child.stdin?.end(input)
  })

export const highlightNushellPreviewAsync = async (
  text: string,
): Promise<string | undefined> => {
  if (Buffer.byteLength(text) > 32_768) return undefined
  const executable = Effect.runSync(
    Effect.option(resolveNushellPath(homedir())),
  )
  if (executable._tag === "None") return undefined
  return runPreviewProcess(
    executable.value,
    [
      "--no-config-file",
      "--stdin",
      "-c",
      "$in | nu-highlight | print --no-newline",
    ],
    text,
    262_144,
  )
}

export const formatNushellPreviewAsync = async (
  raw: string,
  width: number,
): Promise<string> => {
  if (Buffer.byteLength(raw) > 32_768) return raw
  try {
    const root = join(homedir(), ".pi/agent")
    const settings = JSON.parse(
      await readFile(join(root, "nuten.json"), "utf8"),
    )
    const directory = await mkdtemp(join(tmpdir(), "pi-nuten-"))
    const config = join(directory, "nuten.json")
    try {
      await writeFile(
        config,
        JSON.stringify({ ...settings, line_width: Math.max(1, width) }),
      )
      const output = await runPreviewProcess(
        join(root, "bin/nuten"),
        ["format", "--config", config, "-"],
        raw,
        65_536,
      )
      return output?.trimEnd() || raw
    } finally {
      await unlink(config).catch(() => undefined)
      await rmdir(directory).catch(() => undefined)
    }
  } catch {
    return raw
  }
}

export const formatCommandForDisplay = (
  raw: string,
  format: (text: string, width?: number) => string | undefined = runNuten,
  width?: number,
): string => format(raw, width) || raw
