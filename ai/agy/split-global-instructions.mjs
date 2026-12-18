import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const MAX_RULE_BYTES = 24000
export const FRONTMATTER = "---\ntrigger: always_on\n---\n\n"

const splitLinesPreservingNewlines = text =>
  text.length === 0 ? [] : (text.match(/[^\n]*\n|[^\n]+$/g) ?? [])

const matchOpeningFence = line => {
  const match = /^ {0,3}(`{3,}|~{3,})(.*?)\r?\n?$/.exec(line)
  if (!match) return null
  const [, marker, info] = match
  if (marker[0] === "`" && info.includes("`")) return null
  return { char: marker[0], length: marker.length }
}

const isClosingFence = (line, fence) => {
  const match = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?\n?$/.exec(line)
  if (!match) return false
  const marker = match[1]
  return marker[0] === fence.char && marker.length >= fence.length
}

const splitSections = content => {
  const lines = splitLinesPreservingNewlines(content)
  const sections = []
  let current = ""
  let activeFence = null

  for (const line of lines) {
    if (activeFence === null) {
      if (/^## /.test(line) && current.length > 0) {
        sections.push(current)
        current = line
      } else {
        current += line
      }
      activeFence = matchOpeningFence(line)
    } else {
      current += line
      if (isClosingFence(line, activeFence)) {
        activeFence = null
      }
    }
  }
  if (current.length > 0) {
    sections.push(current)
  }
  return sections
}

export const splitMarkdownRules = (content, maxBytes = MAX_RULE_BYTES) => {
  const frontmatterBytes = Buffer.byteLength(FRONTMATTER, "utf8")
  const maxBodyBytes = maxBytes - frontmatterBytes
  if (maxBodyBytes <= 0) {
    throw new Error(
      `maxBytes (${maxBytes}) must exceed frontmatter size (${frontmatterBytes})`,
    )
  }

  const chunks = []
  let current = ""
  let currentBytes = 0

  const flush = () => {
    if (current.length > 0) {
      chunks.push(current)
      current = ""
      currentBytes = 0
    }
  }

  for (const section of splitSections(content)) {
    const sectionBytes = Buffer.byteLength(section, "utf8")
    if (sectionBytes <= maxBodyBytes) {
      if (currentBytes > 0 && currentBytes + sectionBytes > maxBodyBytes) {
        flush()
      }
      current += section
      currentBytes += sectionBytes
      continue
    }

    flush()
    for (const line of splitLinesPreservingNewlines(section)) {
      const lineBytes = Buffer.byteLength(line, "utf8")
      if (lineBytes > maxBodyBytes) {
        throw new Error(
          `Single line (${lineBytes} bytes) exceeds rule body limit (${maxBodyBytes} bytes)`,
        )
      }
      if (currentBytes > 0 && currentBytes + lineBytes > maxBodyBytes) {
        flush()
      }
      current += line
      currentBytes += lineBytes
    }
  }
  flush()

  if (chunks.length === 0) {
    chunks.push("")
  }

  const width = Math.max(2, String(chunks.length).length)
  return chunks.map((body, index) => ({
    filename: `${String(index + 1).padStart(width, "0")}-global-instructions.md`,
    content: FRONTMATTER + body,
  }))
}

export const writeGlobalInstructionsPlugin = (
  sourcePath,
  outDir,
  maxBytes = MAX_RULE_BYTES,
) => {
  const source = readFileSync(sourcePath, "utf8")
  const rules = splitMarkdownRules(source, maxBytes)
  const rulesDir = path.join(outDir, "rules")

  mkdirSync(rulesDir, { recursive: true })
  writeFileSync(
    path.join(outDir, "plugin.json"),
    `${JSON.stringify({ name: "global-instructions", version: "1.0.0" }, null, 2)}\n`,
    "utf8",
  )
  for (const rule of rules) {
    writeFileSync(path.join(rulesDir, rule.filename), rule.content, "utf8")
  }
  return rules
}

const isMainModule = () => {
  if (!process.argv[1]) return false
  try {
    return (
      realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url))
    )
  } catch {
    return false
  }
}

if (isMainModule()) {
  const [sourcePath, outDir] = process.argv.slice(2)
  if (!sourcePath || !outDir) {
    console.error(
      "Usage: node split-global-instructions.mjs <source-path> <out-dir>",
    )
    process.exit(1)
  }
  writeGlobalInstructionsPlugin(sourcePath, outDir)
}
