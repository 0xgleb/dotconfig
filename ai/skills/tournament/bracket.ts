import { readFile } from "node:fs/promises"
import { json } from "node:stream/consumers"

const text = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)

export interface TournamentRun {
  readonly objective: string
  readonly rubric: string
  readonly judge: "agy" | "astra"
  readonly entrants: readonly (string | null)[]
  readonly error?: undefined
}

export type StartResult = TournamentRun | { readonly error: string }

export const start = (config: unknown): StartResult => {
  if (!record(config) || !text(config.objective) || !text(config.rubric))
    return { error: "Freeze a nonempty objective and rubric before dispatch" }
  const count = config.count ?? 16
  const judge = config.judge ?? "agy"
  const cohorts = config.cohorts ?? [{ count }]
  if (
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 2 ||
    count > 16
  )
    return { error: "Expected 2 to 16 entrants per workflow" }
  if (judge !== "agy" && judge !== "astra") return { error: "Unknown judge" }
  if (
    !Array.isArray(cohorts) ||
    cohorts.length > count ||
    cohorts.some(
      group =>
        !record(group) ||
        typeof group.count !== "number" ||
        !Number.isSafeInteger(group.count) ||
        group.count < 1 ||
        group.count > count ||
        (group.direction !== undefined && !text(group.direction)),
    ) ||
    cohorts.reduce((sum, group) => sum + Number(group.count), 0) !== count
  )
    return { error: "Invalid cohort directions or total" }
  return {
    objective: config.objective,
    rubric: config.rubric,
    judge,
    entrants: cohorts.flatMap(group =>
      Array<string | null>(Number(group.count)).fill(
        (group.direction as string | undefined) ?? null,
      ),
    ),
  }
}

export interface MatchPair {
  readonly id: string
  readonly A: string
  readonly B: string
}

export interface PendingChoice {
  readonly id: string
  readonly winner: string
  readonly combined: string
  readonly rationale: string
}

export type BracketResult =
  | { readonly error: string }
  | {
      readonly round: number
      readonly judged: number
      readonly advanced: number
      readonly bye: string | undefined
      readonly pending: readonly MatchPair[]
      readonly choices: readonly PendingChoice[]
      readonly winner?: undefined
      readonly error?: undefined
    }
  | {
      readonly winner: string
      readonly judged: number
      readonly advanced: number
      readonly error?: undefined
    }

export const bracket = (
  run: TournamentRun,
  proposals: unknown,
  matches: unknown,
): BracketResult => {
  if (
    !Array.isArray(proposals) ||
    proposals.length !== run.entrants.length ||
    !proposals.every(text) ||
    !record(matches)
  )
    return { error: "Incomplete proposals or match ledger" }
  let active: string[] = proposals
  let judged = 0
  let advanced = 0
  const seen = new Set<string>()
  for (let round = 1; active.length > 1; round++) {
    const pending: MatchPair[] = []
    const choices: PendingChoice[] = []
    const next: string[] = []
    const bye = active.length % 2 ? active.at(-1) : undefined
    for (let i = 0; i + 1 < active.length; i += 2) {
      const id = `${round}.${1 + i / 2}`
      const pair: MatchPair = { id, A: active[i]!, B: active[i + 1]! }
      seen.add(id)
      if (!Object.hasOwn(matches, id)) {
        pending.push(pair)
        continue
      }
      const item = matches[id]
      if (
        !record(item) ||
        (item.winner !== "A" && item.winner !== "B") ||
        !text(item.combined) ||
        !text(item.rationale)
      )
        return { error: `Invalid verdict ${id}` }
      judged++
      const winner = pair[item.winner]
      if (!Object.hasOwn(item, "decision")) {
        choices.push({
          id,
          winner,
          combined: item.combined,
          rationale: item.rationale,
        })
        continue
      }
      const choice = item.decision
      if (
        !record(choice) ||
        (choice.advance !== "winner" && choice.advance !== "combined") ||
        !text(choice.rationale)
      )
        return { error: `Invalid foreground decision ${id}` }
      next.push(choice.advance === "winner" ? winner : item.combined)
      advanced++
    }
    if (pending.length || choices.length) {
      if (Object.keys(matches).some(id => !seen.has(id)))
        return { error: "Unexpected or premature match" }
      return { round, judged, advanced, bye, pending, choices }
    }
    if (bye !== undefined) next.push(bye)
    active = next
  }
  if (Object.keys(matches).some(id => !seen.has(id)))
    return { error: "Unexpected match" }
  return { winner: active[0]!, judged, advanced }
}

const recover = (input: unknown) => {
  if (
    !record(input) ||
    !Array.isArray(input.ids) ||
    !Array.isArray(input.results) ||
    input.ids.length < 1 ||
    input.ids.length > 8 ||
    !input.ids.every(text) ||
    new Set(input.ids).size !== input.ids.length
  )
    return { error: "Invalid batch manifest" }

  const received = new Map<string, Record<string, unknown>>()
  for (const result of input.results) {
    if (
      !record(result) ||
      typeof result.id !== "string" ||
      !input.ids.includes(result.id) ||
      received.has(result.id)
    )
      return { error: "Unexpected or duplicate return" }
    received.set(result.id, result)
  }

  const complete: { id: string; output: string }[] = []
  const unfinished: { id: string; reason: string }[] = []
  for (const id of input.ids) {
    const result = received.get(id)
    if (!result) {
      unfinished.push({ id, reason: "Missing return" })
      continue
    }
    const reply = record(result.reply) ? result.reply : undefined
    const error = result.error
    const output = reply?.output ?? reply?.retainedOutput
    if (
      error === undefined &&
      reply?.status === "completed" &&
      text(output) &&
      output.length === reply.outputCharacters
    ) {
      complete.push({ id, output })
    } else {
      const reason = [error, reply?.reason].find(text) ?? "Incomplete output"
      unfinished.push({ id, reason })
    }
  }
  return { complete, unfinished }
}

if (import.meta.main && process.argv[2] === "--recover") {
  const result = recover(await json(process.stdin).catch(() => null))
  console.log(JSON.stringify(result))
  if ("error" in result && result.error) process.exitCode = 1
} else if (import.meta.main && process.argv[2] === "--verdict") {
  const item = await json(process.stdin).catch(() => null)
  if (
    record(item) &&
    Object.keys(item).length === 3 &&
    (item.winner === "A" || item.winner === "B") &&
    text(item.combined) &&
    text(item.rationale)
  ) {
    console.log(JSON.stringify(item))
  } else {
    console.error("Expected only winner A or B, combined and rationale")
    process.exitCode = 1
  }
} else if (import.meta.main) {
  const input = JSON.parse(await readFile(process.argv[2]!, "utf8")) as {
    config?: unknown
    proposals?: unknown
    matches?: unknown
  }
  const run = start(input?.config)
  const result =
    run.error || input.proposals === undefined
      ? run
      : bracket(run, input.proposals, input.matches)
  console.log(JSON.stringify(result))
  if (result.error) process.exitCode = 1
}
