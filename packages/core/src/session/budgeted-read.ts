import { Token } from "../util"

export interface BudgetedReadResult {
  text: string
  truncated: boolean
  totalTokens: number
}

const HINT_MARGIN = 20

function prefixOnLineBoundary(text: string, maxBytes: number): string {
  const slice = Token.slicePrefix(text, maxBytes)
  const lastNewline = slice.lastIndexOf("\n")
  return lastNewline >= 0 ? slice.slice(0, lastNewline) : ""
}

function plainHint(filePath: string, budgetTokens: number, totalTokens: number, offset: number): string {
  return (
    `\n\n⚠️ Truncated at ~${budgetTokens} tokens. ` +
    `${filePath} is ~${totalTokens} tokens total. ` +
    `Read("${filePath}", offset=${offset}) for the rest.`
  )
}

function structureHint(filePath: string, budgetTokens: number, totalTokens: number): string {
  return (
    `\n\n⚠️ Truncated at ~${budgetTokens} tokens. ` +
    `${filePath} is ~${totalTokens} tokens total. ` +
    `Read("${filePath}") for full content.`
  )
}

// Never return more than budgetTokens: reserve the hint first, then fill only
// whole lines. A single line too large for the remaining budget is omitted.
export async function readBudgeted(
  filePath: string,
  budgetTokens: number,
): Promise<BudgetedReadResult | undefined> {
  const fullText = await Bun.file(filePath).text().catch(() => undefined as string | undefined)
  if (fullText === undefined) return undefined
  const totalTokens = Token.estimate(fullText)
  if (totalTokens <= budgetTokens) return { text: fullText, truncated: false, totalTokens }
  // MiMo 58f9aa6 (#2922): the estimate counts bytes, so the content budget does too.
  const contentBytes = budgetTokens * Token.BYTES_PER_TOKEN - Buffer.byteLength(plainHint(filePath, budgetTokens, totalTokens, 0)) - HINT_MARGIN
  const clean = prefixOnLineBoundary(fullText, contentBytes)
  return { text: clean + plainHint(filePath, budgetTokens, totalTokens, clean.length), truncated: true, totalTokens }
}

type Section = {
  header: string
  italic: string
  body: string[]
  indexLines: string[]
}

// Checkpoint templates use '### ' sections while MEMORY.md uses '## '; the level is explicit.
function parseSections(text: string, level: number): { preamble: string[]; sections: Section[] } {
  const prefix = "#".repeat(level) + " "
  const preamble: string[] = []
  const sections: Section[] = []
  let current: Section | null = null
  let italicSeen = false

  for (const line of text.split("\n")) {
    if (line.startsWith(prefix)) {
      if (current) sections.push(current)
      current = { header: line, italic: "", body: [], indexLines: [] }
      italicSeen = false
      continue
    }
    if (current) {
      if (!italicSeen && line.startsWith("_") && line.endsWith("_")) {
        current.italic = line
        italicSeen = true
        continue
      }
      if (/^- See \S+\.md \(\d+/.test(line.trim())) current.indexLines.push(line)
      current.body.push(line)
    } else {
      preamble.push(line)
    }
  }
  if (current) sections.push(current)
  return { preamble, sections }
}

// The cap previously never truncated a '### ' checkpoint because sections were parsed only at '## '.
export async function readBudgetedSectionAware(
  filePath: string,
  budgetTokens: number,
  sectionLevel = 2,
): Promise<BudgetedReadResult | undefined> {
  const fullText = await Bun.file(filePath).text().catch(() => undefined as string | undefined)
  if (fullText === undefined) return undefined
  const totalTokens = Token.estimate(fullText)
  if (totalTokens <= budgetTokens) return { text: fullText, truncated: false, totalTokens }

  // Legacy '## ' checkpoints must still truncate when a level-3 read finds no sections.
  let parsed = parseSections(fullText, sectionLevel)
  if (parsed.sections.length === 0 && sectionLevel !== 2) parsed = parseSections(fullText, 2)
  const { preamble, sections } = parsed
  const hint = structureHint(filePath, budgetTokens, totalTokens)
  const contentBytes = budgetTokens * Token.BYTES_PER_TOKEN - Buffer.byteLength(hint) - HINT_MARGIN

  // No headings at any level: line-bounded prefix instead of the whole file.
  if (sections.length === 0) {
    const clean = prefixOnLineBoundary(fullText, contentBytes)
    return { text: clean + hint, truncated: true, totalTokens }
  }

  const headerOnlyTokens = Token.estimate(
    [...preamble, ...sections.flatMap((s) => [s.header, s.italic, ...s.indexLines])].join("\n"),
  )

  if (headerOnlyTokens >= budgetTokens) {
    const clean = prefixOnLineBoundary(
      [...preamble, ...sections.flatMap((s) => [s.header, s.italic, ...s.indexLines, ""])].join("\n"),
      contentBytes,
    )
    return { text: clean + hint, truncated: true, totalTokens }
  }

  const out: string[] = []
  let used = 0
  const append = (line: string) => {
    const next = used + (out.length > 0 ? 1 : 0) + Buffer.byteLength(line)
    if (next > contentBytes) return false
    out.push(line)
    used = next
    return true
  }

  if (!preamble.every(append)) return { text: out.join("\n") + hint, truncated: true, totalTokens }

  for (const sec of sections) {
    if (![sec.header, sec.italic, ...sec.indexLines].filter((line) => line.length > 0).every(append)) break
    const bodyLines = sec.body.filter((line) => !sec.indexLines.includes(line))
    for (const line of bodyLines) {
      if (append(line)) continue
      break
    }
    append("")
  }

  return { text: out.join("\n") + hint, truncated: true, totalTokens }
}
