export interface LocalInstruction {
  /** Exact source path reported during local prompt assembly. */
  readonly path: string
  /** Source text captured at assembly, not read back from the request. */
  readonly content: string
}

export const includedAddenda = (
  sources: readonly LocalInstruction[],
  addendum: string | undefined,
  assembled = sources.map(source => source.content).join("\n\n"),
): readonly LocalInstruction[] => {
  if (!addendum || addendum !== assembled) return []
  return sources.filter(source => source.content.length > 0)
}

export const includedInstructions = (
  sources: readonly LocalInstruction[],
  admitted: ReadonlySet<string>,
  projectContext: string | undefined,
): readonly LocalInstruction[] => {
  if (projectContext === undefined || sources.length === 0) return []
  const expectedContext = [
    "Project-specific instructions and guidelines:",
    ...sources.map(
      ({ path, content }) =>
        `<project_instructions path="${path}">\n${content}\n</project_instructions>`,
    ),
  ].join("\n\n")
  if (projectContext !== expectedContext) return []
  return sources.filter(({ path }) => admitted.has(path))
}
