import { readFile } from "node:fs/promises"
import { json } from "node:stream/consumers"

const text = value => typeof value === "string" && value.trim().length > 0

const record = value =>
  value !== null && typeof value === "object" && !Array.isArray(value)

export const start = config => {
  if (!record(config) || !text(config.objective) || !text(config.rubric))
    return { error: "Freeze a nonempty objective and rubric before dispatch" }
  const { count = 16, judge = "agy", cohorts = [{ count }] } = config
  if (!Number.isSafeInteger(count) || count < 2 || count > 16)
    return { error: "Expected 2 to 16 entrants per workflow" }
  if (judge !== "agy" && judge !== "astra") return { error: "Unknown judge" }
  if (
    !Array.isArray(cohorts) ||
    cohorts.length > count ||
    cohorts.some(
      group =>
        !record(group) ||
        !Number.isSafeInteger(group.count) ||
        group.count < 1 ||
        group.count > count ||
        (group.direction !== undefined && !text(group.direction)),
    ) ||
    cohorts.reduce((sum, group) => sum + group.count, 0) !== count
  )
    return { error: "Invalid cohort directions or total" }
  return {
    objective: config.objective,
    rubric: config.rubric,
    judge,
    entrants: cohorts.flatMap(group =>
      Array(group.count).fill(group.direction ?? null),
    ),
  }
}

export const bracket = (run, proposals, matches) => {
  if (
    !Array.isArray(proposals) ||
    proposals.length !== run.entrants.length ||
    !proposals.every(text) ||
    !record(matches)
  )
    return { error: "Incomplete proposals or match ledger" }
  let active = proposals
  let judged = 0
  let advanced = 0
  const seen = new Set()
  for (let round = 1; active.length > 1; round++) {
    const pending = []
    const choices = []
    const next = []
    const bye = active.length % 2 ? active.at(-1) : undefined
    for (let i = 0; i + 1 < active.length; i += 2) {
      const id = `${round}.${1 + i / 2}`
      const pair = { id, A: active[i], B: active[i + 1] }
      seen.add(id)
      if (!Object.hasOwn(matches, id)) {
        pending.push(pair)
        continue
      }
      const item = matches[id]
      if (
        !record(item) ||
        !["A", "B"].includes(item.winner) ||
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
        !["winner", "combined"].includes(choice.advance) ||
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
  return { winner: active[0], judged, advanced }
}

const recover = input => {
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

  const received = new Map()
  for (const result of input.results) {
    if (
      !record(result) ||
      !input.ids.includes(result.id) ||
      received.has(result.id)
    )
      return { error: "Unexpected or duplicate return" }
    received.set(result.id, result)
  }

  const complete = []
  const unfinished = []
  for (const id of input.ids) {
    const result = received.get(id)
    if (!result) {
      unfinished.push({ id, reason: "Missing return" })
      continue
    }
    const { reply, error } = result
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
  if (result.error) process.exitCode = 1
} else if (import.meta.main && process.argv[2] === "--verdict") {
  const item = await json(process.stdin).catch(() => null)
  if (
    record(item) &&
    Object.keys(item).length === 3 &&
    ["A", "B"].includes(item.winner) &&
    text(item.combined) &&
    text(item.rationale)
  ) {
    console.log(JSON.stringify(item))
  } else {
    console.error("Expected only winner A or B, combined and rationale")
    process.exitCode = 1
  }
} else if (import.meta.main) {
  const input = JSON.parse(await readFile(process.argv[2], "utf8"))
  const run = start(input?.config)
  const result =
    run.error || input.proposals === undefined
      ? run
      : bracket(run, input.proposals, input.matches)
  console.log(JSON.stringify(result))
  if (result.error) process.exitCode = 1
}
