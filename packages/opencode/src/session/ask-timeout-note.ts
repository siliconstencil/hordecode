// Hordecode: a permission prompt that nobody answered (permission/index.ts DEFAULT_PERMISSION_TIMEOUT, or the
// skip-all forced-ask bound) fails the tool call and the turn goes on. The error sits inside the tool row; a user
// who was away needs a plain line in the transcript and in the return recap. No upstream equivalent in opencode 1.19.6.
import type { SessionV1 } from "@opencode-ai/core/v1/session"

// PermissionV1.TimeoutError message (core/src/v1/permission.ts).
const TIMEOUT_RE = /^Permission request timed out after (\d+)s, (command|tool call) not run\./
// Skip-all forced ask (permission/index.ts CorrectedError feedback); the processor prefixes CorrectedError text.
const FORCED_RE = /No user response within (\d+)s \(auto-approve mode is on, user likely away\)/

export type AskTimeout = { tool: string; seconds: number; command: boolean }

export function parseAskTimeout(tool: string, error: string): AskTimeout | undefined {
  const m = TIMEOUT_RE.exec(error)
  if (m) return { tool, seconds: Number(m[1]), command: m[2] === "command" }
  const f = FORCED_RE.exec(error)
  if (f) return { tool, seconds: Number(f[1]), command: tool === "bash" }
  return undefined
}

export function duration(seconds: number) {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} min`
  return `${seconds} s`
}

export function askTimeoutNoteText(t: AskTimeout) {
  return `Permission for ${t.tool} timed out after ${duration(t.seconds)}; the ${t.command ? "command" : "tool call"} was not run.`
}

// A message the person typed (cron fires, inbox wakes and other injected prompts carry only synthetic text).
function typedByUser(message: SessionV1.WithParts) {
  if (message.info.role !== "user") return false
  return message.parts.some((p) => (p.type === "text" && !p.synthetic) || p.type === "file")
}

// Time of the last message the person typed (0 when none).
export function lastTypedAt(history: readonly SessionV1.WithParts[]) {
  const m = history.findLast(typedByUser)
  return m ? m.info.time.created : 0
}

// Timed-out asks that ended after `since`, read from the errored tool parts themselves so the recap does not
// depend on the transcript note (`notices: false`). Works for the root and for its child sessions alike.
export function timedOutAfter(history: readonly SessionV1.WithParts[], since: number): AskTimeout[] {
  const out: AskTimeout[] = []
  for (const message of history) {
    for (const part of message.parts) {
      if (part.type === "tool" && part.state.status === "error") {
        if (part.state.time.end <= since) continue
        const t = parseAskTimeout(part.tool, part.state.error)
        if (t) out.push(t)
        continue
      }
      // A doom_loop ask has no failed tool part; its note carries the data.
      if (part.type === "text" && (part.time?.start ?? 0) > since) {
        const meta = part.metadata?.permissionTimeout as (AskTimeout & { doomLoop?: boolean }) | undefined
        if (meta?.doomLoop && typeof meta.tool === "string") out.push(meta)
      }
    }
  }
  return out
}

// Timed-out asks after the last message the person typed (the stretch they were away for).
export function timedOutSinceLastUser(history: readonly SessionV1.WithParts[]): AskTimeout[] {
  return timedOutAfter(history, lastTypedAt(history))
}

export function recapTimeoutLine(list: readonly AskTimeout[]) {
  if (list.length === 0) return ""
  const tools = [...new Set(list.map((t) => t.tool))].join(", ")
  return list.length === 1
    ? `While you were away a permission prompt for ${tools} timed out; it was not run.`
    : `While you were away ${list.length} permission prompts timed out (${tools}); they were not run.`
}
