/* Adapted from opencode 2.5.0 packages/tui/src/routes/session/find.ts for Hordecode 1.x TUI shapes. */
import type { AssistantMessage, Part, TextPart, UserMessage } from "@opencode-ai/sdk/v2"

export type FindMessage = UserMessage | AssistantMessage | { id: string; role: "compaction"; summary?: string; error?: { type?: string; message?: string }; status?: string }

/** A searchable transcript part, keyed to its message/part anchor. */
export type FindPart = { messageID: string; partID: string; text: string }
export type FindMatch = { messageID: string; partID: string; occurrence: number }
export type FindRange = { start: number; end: number }

function isTextPart(part: Part): part is TextPart {
  return part.type === "text"
}

function textPart(part: TextPart) {
  if (part.ignored) return ""
  if (part.metadata?.recap || part.metadata?.cronNotice || part.metadata?.permissionTimeout || part.metadata?.permissionRejected || part.metadata?.advisor) return ""
  return part.text.trim()
}

/**
 * Searchable text in transcript order: user prompts, assistant text and compaction summaries.
 * Excludes synthetic user text, reasoning, tool output, and display-only ignored/metadata text.
 */
export function findParts(
  messages: readonly { id: string; role: string }[],
  partsOf: (messageID: string) => readonly Part[],
  messageOf: (messageID: string) => unknown,
) {
  return messages.flatMap((msg): FindPart[] => {
    const parts = partsOf(msg.id)
    if (msg.role === "user") {
      const text = parts
        .flatMap((part) => {
          if (part.type !== "text" || part.synthetic) return []
          if (part.ignored) return []
          const value = part.text.trim()
          return value ? [value] : []
        })
        .join("\n\n")
      return text ? [{ messageID: msg.id, partID: "message", text }] : []
    }

    if (msg.role === "assistant") {
      return parts.flatMap((part) => {
        if (!isTextPart(part)) return []
        const text = textPart(part)
        return text ? [{ messageID: msg.id, partID: part.id, text }] : []
      })
    }

    if (msg.role === "compaction") {
      const item = messageOf(msg.id) as { summary?: string; error?: { type?: string; message?: string }; status?: string } | undefined
      if (!item) return []
      const text = (item.status !== "failed" ? item.summary ?? "" : item.error?.type === "aborted" ? "" : item.error?.message ?? "").trim()
      return text ? [{ messageID: msg.id, partID: "message", text }] : []
    }

    return []
  })
}

/** Plain, case-insensitive text; surrounding whitespace in the query is ignored. */
export function findPattern(query: string) {
  const text = Array.from(query.trim(), (char) =>
    char.toLowerCase().length === char.length ? char.toLowerCase() : char,
  ).join("")
  if (!text) return
  // i, I, dotted I and dotless i match each other: neither the "i" flag nor toLowerCase pairs the Turkish letters.
  return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[iI\u0130\u0131]/g, "[iI\\u0130\\u0131]"), "giu")
}

/** Non-overlapping occurrences, in order. */
export function findRanges(text: string, pattern: RegExp | undefined): FindRange[] {
  if (!pattern) return []
  return [...text.matchAll(pattern)].map((match) => ({ start: match.index, end: match.index + match[0].length }))
}

export function sameFindMatch(a: FindMatch | undefined, b: FindMatch | undefined) {
  return !!a && !!b && a.messageID === b.messageID && a.partID === b.partID && a.occurrence === b.occurrence
}

export function findMatches(parts: readonly FindPart[], pattern: RegExp | undefined) {
  if (!pattern) return []
  return parts.flatMap((part) =>
    findRanges(part.text, pattern).map((_, occurrence) => ({
      messageID: part.messageID,
      partID: part.partID,
      occurrence,
    })),
  )
}

export function splitFindText(text: string, pattern: RegExp | undefined, current: number) {
  const ranges = findRanges(text, pattern)
  if (ranges.length === 0) return [{ text, match: false, current: false }]
  const cuts = [...new Set([0, ...ranges.flatMap((r) => [r.start, r.end]), text.length])].sort((a, b) => a - b)
  return cuts.slice(1).flatMap((end, index) => {
    const start = cuts[index]!
    const value = text.slice(start, end)
    if (!value) return []
    const occurrence = ranges.findIndex((r) => r.start <= start && start < r.end)
    return [{ text: value, match: occurrence !== -1, current: occurrence === current }]
  })
}

// Hordecode-own: a jump centered the top of a long part, so the match itself could sit
// below the screen ("1/1" with nothing visible). Estimate the wrapped row of the match inside its part.
export function matchRow(text: string, start: number, width: number) {
  const w = Math.max(1, width)
  const lines = text.slice(0, start).split("\n")
  const last = lines.pop() ?? ""
  return lines.reduce((rows, line) => rows + Math.max(1, Math.ceil(line.length / w)), 0) + Math.floor(last.length / w)
}
