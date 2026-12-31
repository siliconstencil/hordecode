import { Context } from "effect"
import { Log } from "@opencode-ai/core/util"

// Upstream opencode v1.19.6 has no write-hold timing or logging.
export const WRITE_HOLD_THRESHOLD_MS = 2000

export const WriteLabel = Context.Reference<string>("@opencode/v2/storage/WriteLabel", {
  defaultValue: () => "unnamed",
})

const log = Log.create({ service: "dbx.write-hold" })

export function logWriteHold(label: string, durationMs: number) {
  if (durationMs <= WRITE_HOLD_THRESHOLD_MS) return
  log.warn("write transaction held lock", { label, durationMs: Math.round(durationMs), pid: process.pid })
}

function skipWhitespace(query: string, start: number) {
  let index = start
  while (index < query.length) {
    const code = query.charCodeAt(index)
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13) break
    index++
  }
  return index
}

function skipWord(query: string, start: number) {
  let index = start
  while (index < query.length) {
    const code = query.charCodeAt(index)
    if (code <= 32 || code === 59 || code === 40) break
    index++
  }
  return index
}

function startsWord(query: string, start: number, word: string) {
  if (start + word.length > query.length) return false
  for (let index = 0; index < word.length; index++) {
    let code = query.charCodeAt(start + index)
    if (code >= 65 && code <= 90) code += 32
    if (code !== word.charCodeAt(index)) return false
  }
  if (start + word.length === query.length) return true
  const next = query.charCodeAt(start + word.length)
  return next <= 32 || next === 59
}

export function transactionControl(query: string): "begin" | "finish" | "none" {
  const start = skipWhitespace(query, 0)
  if (start === query.length) return "none"
  const first = query.charCodeAt(start) | 32
  if (first === 98) return startsWord(query, start, "begin") ? "begin" : "none"
  if (first === 99) return startsWord(query, start, "commit") ? "finish" : "none"
  if (first === 101) return startsWord(query, start, "end") ? "finish" : "none"
  if (first !== 114 || !startsWord(query, start, "rollback")) return "none"
  let next = skipWhitespace(query, skipWord(query, start + 8))
  if (startsWord(query, next, "transaction")) {
    next = skipWhitespace(query, skipWord(query, next + 11))
  }
  if (startsWord(query, next, "to")) return "none"
  return "finish"
}
