import { visibleWidth } from "@earendil-works/pi-tui"

// Match only plain list elements and complete quote-delimited literals.
const loopListHeader =
  /^( *)(for [\w-]+ in \[)( *(?:"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'|[\w./-]+)(?:(?: *, *| +)(?:"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*'|[\w./-]+))* *)\]( \{)$/u
const listElement = /"(?:[^"\\]|\\.)*"|'[^']*'|[\w./-]+/gu

const reflowLoopList = (text: string, width: number): string => {
  const newline = text.indexOf("\n")
  const header = newline < 0 ? text : text.slice(0, newline)
  if (visibleWidth(header) <= width) return text
  const match = loopListHeader.exec(header)
  if (!match) return text
  const [, indent, prefix, list, suffix] = match
  const elements = list?.match(
    new RegExp(`(?:${listElement.source})(?: *,)?`, "gu"),
  )
  if (!elements || elements.length < 2) return text
  return (
    [
      `${indent}${prefix}`,
      ...elements.map(element => `${indent}  ${element}`),
      `${indent}]${suffix}`,
    ].join("\n") + (newline < 0 ? "" : text.slice(newline))
  )
}

// Preserve source when the boundaries cannot be classified reliably.
export const breakAtNushellBoundaries = (
  text: string,
  width: number,
  keepClosurePipeline = false,
): string => {
  if (/[\r\u001b]/u.test(text)) return text
  if (text.includes("\n")) {
    const lines = text.split("\n")
    // Leave opaque literal rows alone without disabling reflow elsewhere.
    const tokens =
      /\br(#+)'[\s\S]*?'\1|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|`[^`]*`|#[^\n]*|[^"'`#]/guy
    const literalRows = new Set<number>()
    let row = 0
    while (tokens.lastIndex < text.length) {
      const token = tokens.exec(text)?.[0]
      if (token === undefined) return text
      const newlines = token.split("\n").length - 1
      if (token.length > 1 && newlines > 0) {
        for (let index = row; index <= row + newlines; index++)
          literalRows.add(index)
      }
      row += newlines
    }
    return lines
      .map((line, index) => {
        if (literalRows.has(index)) return line
        const list = reflowLoopList(line, width)
        if (list !== line) return list
        const command = line.trimStart()
        if (
          !/^(?:if\s|(?:gh|node|but)\s|\^[a-zA-Z][\w-]*\s|.*\bwhere\s+\{\|)/u.test(
            command,
          ) &&
          !command.includes(" | ")
        )
          return line
        const indent = line.slice(0, line.length - command.length)
        return breakAtNushellBoundaries(
          command,
          width - visibleWidth(indent),
          keepClosurePipeline,
        )
          .split("\n")
          .map(row => indent + row)
          .join("\n")
      })
      .map((line, index, rendered) => {
        if (literalRows.has(index) || literalRows.has(index - 1)) return line
        const previous = lines[index - 1]
        const current = lines[index]
        if (!previous || !current) return line
        const command = current.trimStart()
        if (
          !/^(?:\^?[A-Za-z]|\$)/u.test(command) ||
          /^(?:else|and|or)\b/u.test(command)
        )
          return line
        if (/^[})]$/u.test(previous.trim())) return `\n${line}`

        const sameIndent =
          previous.match(/^ */u)?.[0] === current.match(/^ */u)?.[0]
        const startsEnvBlock = /^with-env\s+\{(?:.*\{)?\s*$/u.test(command)
        const previousReflowed = rendered[index - 1]?.includes("\n")
        const reflowed = line.includes("\n") || previousReflowed
        const indentation = (text: string) =>
          visibleWidth(text.slice(0, text.length - text.trimStart().length))
        // The formatter can produce a hanging pipeline before this pass runs.
        let firstStage = index - 1
        let stage = previous
        while (firstStage > 0 && /^\s*\|(?=\s|$)/u.test(stage)) {
          const preceding = lines[firstStage - 1]
          if (preceding === undefined) return line
          stage = preceding
          firstStage--
        }

        const afterPipeline =
          firstStage < index - 1 &&
          !literalRows.has(firstStage) &&
          Boolean(stage.trim()) &&
          indentation(current) <= indentation(stage)
        if (afterPipeline || (sameIndent && previousReflowed))
          return `\n${line}`
        const precedingStatement = previous.trimEnd()
        const endsValue = /[\w"'`]$/u.test(precedingStatement)
        const followsAssignment = /^\s*let\s+.*\)$/u.test(precedingStatement)
        return sameIndent &&
          ((reflowed && endsValue) ||
            (startsEnvBlock && (endsValue || followsAssignment)))
          ? `\n${line}`
          : line
      })
      .join("\n")
  }
  if (visibleWidth(text) <= width) return text
  const stack: string[] = []
  const breaks: Array<{ index: number; indent: string; statementEnd?: true }> =
    []
  let quote: '"' | "'" | undefined
  let bodyStart = -1
  let bodyEnd = -1
  let lastPipe = -1
  let expandedClosure = false
  let closure: { depth: number; indent: string } | undefined

  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (quote) {
      if (quote === '"' && char === "\\") index++
      else if (char === quote) quote = undefined
      continue
    }
    if (
      char === "#" ||
      char === "`" ||
      char === "\\" ||
      text.startsWith('$"', index) ||
      text.startsWith("$'", index)
    )
      return text
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === "{" || char === "[" || char === "(") {
      if (
        char === "{" &&
        stack.length === 0 &&
        /^(?:with-env\s+\{.*\}|if (?:true|false|\(.*\)))\s*$/u.test(
          text.slice(0, index),
        )
      ) {
        if (bodyStart !== -1) return text
        bodyStart = index
        breaks.push({ index: index + 1, indent: "  " })
      }
      const preceding = breaks.at(-1)
      const statement = text
        .slice(Math.max(preceding?.index ?? 0, lastPipe), index)
        .trim()
      const parameters = /^\{\|[\w\s,]*\|/u.exec(text.slice(index))
      if (
        char === "{" &&
        !closure &&
        parameters &&
        /^(?:\|\s*)?where$/u.test(statement)
      ) {
        const indent = preceding?.indent ?? ""
        expandedClosure = true
        closure = { depth: stack.length, indent }
        breaks.push({
          index: index + parameters[0].length,
          indent: `${indent}  `,
        })
        index += parameters[0].length - 1
      }
      stack.push(char)
    } else if (char === "}" || char === "]" || char === ")") {
      if (stack.pop() !== { "}": "{", "]": "[", ")": "(" }[char]) return text
      if (char === "}" && closure?.depth === stack.length) {
        breaks.push({ index, indent: closure.indent })
        closure = undefined
      }
      if (char === "}" && stack.length === 0 && bodyStart >= 0 && bodyEnd < 0) {
        bodyEnd = index
        breaks.push({ index, indent: "" })
      }
    } else {
      const inBody = bodyStart >= 0 && bodyEnd < 0 && stack.length === 1
      if (stack.length !== 0 && !inBody) continue
      if (char === ";")
        breaks.push({
          index: index + 1,
          indent: inBody ? "  " : "",
          ...(inBody ? {} : { statementEnd: true }),
        })
      if (char === "|" && text[index - 1] === " " && text[index + 1] === " ") {
        lastPipe = index
        if (!keepClosurePipeline)
          breaks.push({ index, indent: inBody ? "    " : "  " })
      }
    }
  }
  if (quote || stack.length > 0) return text
  if (breaks.length === 0) {
    const command = text.trim()
    const invocation = /^(\^[a-zA-Z][\w-]*|gh|node|but)( +.*)$/u.exec(command)
    if (!invocation?.[1] || !invocation[2]) return text
    const [, head, tail] = invocation
    const args = tail.match(/(?: +)(?:"(?:[^"\\]|\\.)*"|'[^']*'|[\w.,/-]+)+/gu)
    if (!args || args.length < 2 || args.join("") !== tail) return text
    return [`(${head}`, ...args.map(arg => `  ${arg.trimStart()}`), ")"].join(
      "\n",
    )
  }

  let offset = 0
  let indent = ""
  const statements: string[][] = []
  const finish = (lines: string[]) => {
    const first = lines[0]
    const command = first?.replace(/;$/u, "")
    if (first && command && visibleWidth(first) > width) {
      const expanded = breakAtNushellBoundaries(command, width)
      if (expanded.includes("\n")) {
        statements.push([
          ...(expanded + (first.endsWith(";") ? ";" : "")).split("\n"),
          ...lines.slice(1),
        ])
        return
      }
    }
    statements.push(lines)
  }
  let rows: string[] = []
  for (const boundary of breaks) {
    const segment = text.slice(offset, boundary.index).trim()
    const row = indent + segment
    rows.push(row)
    if (boundary.statementEnd) {
      finish(rows)
      rows = []
    }
    offset = boundary.index
    indent = boundary.indent
  }
  const tail = text.slice(offset).trim()
  if (tail || rows.length > 0) finish([...rows, indent + tail])
  if (expandedClosure && !keepClosurePipeline && width > 0) {
    const inline = breakAtNushellBoundaries(text, 0, true)
    if (inline.split("\n").every(line => visibleWidth(line) <= width))
      return inline
  }
  return statements
    .map((lines, index) => {
      const previous = statements[index - 1]
      const space =
        previous && (previous.length > 1 || lines.length > 1) ? "\n" : ""
      return space + lines.join("\n")
    })
    .join("\n")
}
