export interface MarkdownRuleChunk {
  readonly filename: string
  readonly content: string
}

export const MAX_RULE_BYTES: number
export const FRONTMATTER: string

export const splitMarkdownRules: (
  content: string,
  maxBytes?: number,
) => MarkdownRuleChunk[]

export const writeGlobalInstructionsPlugin: (
  sourcePath: string,
  outDir: string,
  maxBytes?: number,
) => MarkdownRuleChunk[]
