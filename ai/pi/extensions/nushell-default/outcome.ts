export const commandOutcome = (
  failed: boolean,
  text: string,
  started: boolean,
  details?: unknown,
  durationMs?: number,
) => {
  const executed = started || durationMs !== undefined
  const blocked =
    typeof details === "object" &&
    details !== null &&
    "blockedBeforeExecution" in details &&
    details.blockedBeforeExecution === true
  const refusal =
    failed && (blocked || !executed)
      ? /^(?:Auto-classifier verdict|Deterministic policy verdict|Classifier remediation required):\s*/u.exec(
          text,
        )
      : null
  if (refusal) {
    const explanation = text.slice(refusal[0].length)
    const split = explanation.search(
      /\n\n(?:Missing evidence|Permission needed|Restriction): /,
    )
    return {
      icon: "▲",
      explanation,
      ...(split > 0 ? { summary: explanation.slice(0, split) } : {}),
      refusal: true,
    }
  }
  return {
    icon: failed ? (executed && !blocked ? "✖" : "▲") : "",
    explanation: text,
    refusal: failed && blocked,
  }
}
