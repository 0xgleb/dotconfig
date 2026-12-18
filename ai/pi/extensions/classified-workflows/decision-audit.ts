import { createHash, randomUUID } from "node:crypto"
import type { Boundary, Decision } from "./core.ts"

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16)

const safeModel = (model: string | undefined) =>
  model &&
  model.length <= 192 &&
  !model.includes("..") &&
  /^[\w.-]{1,48}(?:\/[\w.:@-]{1,96}){1,3}$/.test(model)
    ? model
    : "unknown"

const safeReasoning = (reasoning: string | undefined) =>
  reasoning && /^[a-z0-9_-]{1,24}$/i.test(reasoning) ? reasoning : "low"

const details = new WeakMap<Decision, string>()

export const decisionDetails = (decision: Decision) => details.get(decision)

export const decisionAudit = () => {
  const records = new Map<string, string>()
  let generation = 0

  const begin = (
    boundary: Boundary,
    policyHash: string,
    evidenceHashes: readonly string[],
  ) => {
    const id = randomUUID()
    const traceGeneration = generation
    const started = performance.now()
    const attempts: string[] = []
    const references = evidenceHashes
      .slice(-12)
      .filter(hash => /^[a-f0-9]{16}$/.test(hash))

    const attempt = (
      model: string | undefined,
      reasoning: string | undefined = "low",
    ) => {
      const index = attempts.length
      const label = `${safeModel(model)} ${safeReasoning(reasoning)}`
      attempts.push(`${label}, usage: unknown`)
      return (usage: number | undefined) => {
        if (usage !== undefined && Number.isSafeInteger(usage) && usage >= 0)
          attempts[index] = `${label}, usage: ${usage} tokens`
      }
    }

    const finish = (decision: Decision) => {
      const elapsed = Math.round(performance.now() - started)
      const category =
        decision.verdict === "allow" ? undefined : decision.rejection?.category
      const summary = [
        `${id} · ${boundary} · ${decision.source} · ${decision.verdict}${category ? ` (${category})` : ""}`,
        `${elapsed} ms · attempts: ${attempts.length} · policy: ${/^[a-f0-9]{16}$/.test(policyHash) ? policyHash : "unknown"}`,
        ...attempts.map((entry, index) => `${index + 1}. ${entry}`),
        `Evidence: ${references.join(", ") || "none"}`,
        `Reason reference: ${digest(decision.reason)}`,
      ].join("\n")
      details.set(decision, summary)
      if (traceGeneration === generation) {
        records.set(id, summary)
        if (records.size > 100) {
          const oldest = records.keys().next().value
          if (oldest) records.delete(oldest)
        }
      }
      return summary
    }
    return { attempt, finish }
  }

  const inspect = (id: string) =>
    id
      ? records.get(id)
      : [...records.values()].slice(-5).reverse().join("\n\n")
  return {
    begin,
    inspect,
    clear: () => {
      generation += 1
      records.clear()
    },
  }
}
