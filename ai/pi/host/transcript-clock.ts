export const formatTranscriptClock = (
  timestamp: number | undefined,
): string | undefined => {
  if (typeof timestamp !== "number") return undefined
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) return undefined
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(value => String(value).padStart(2, "0"))
    .join(":")
}
