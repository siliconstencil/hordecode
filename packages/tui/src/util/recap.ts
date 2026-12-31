export const RECAP_GAP_MS = 15 * 60 * 1000

// Local return recap helpers (no upstream equivalent in opencode 1.19.6 or MiMo 0.1.11/0.12).
export function lastActivity(messages: readonly { time: { created: number; completed?: number } }[], fallback: number) {
  return messages.reduce((latest, message) => Math.max(latest, message.time.completed ?? message.time.created), fallback)
}

export function isRecapDue(input: { lastActivity: number; now: number; gapMs?: number }) {
  return input.now - input.lastActivity >= (input.gapMs ?? RECAP_GAP_MS)
}

export function recapEligible(input: {
  enabled: boolean
  isRoot: boolean
  isMainAgent: boolean
  working: boolean
  pendingAssistant: boolean
  lastActivity: number
  now: number
  gapMs?: number
}) {
  if (!input.enabled || !input.isRoot || !input.isMainAgent) return false
  if (input.working || input.pendingAssistant) return false
  return isRecapDue({ lastActivity: input.lastActivity, now: input.now, gapMs: input.gapMs })
}

export function recapLastActivity(part: unknown) {
  if (!part || typeof part !== "object") return undefined
  const metadata = (part as { metadata?: unknown }).metadata
  if (!metadata || typeof metadata !== "object") return undefined
  const recap = (metadata as { recap?: unknown }).recap
  if (!recap || typeof recap !== "object") return undefined
  const value = (recap as { lastActivity?: unknown }).lastActivity
  return typeof value === "number" ? value : undefined
}

export function hasRecapForActivity(parts: readonly unknown[], activity: number) {
  return parts.some((part) => recapLastActivity(part) === activity)
}

// Milliseconds until the idle gap after lastActivity is reached (+1 ms so the check sees it due), or
// undefined when it is already due or there is no activity yet.
export function recapWakeDelay(input: { lastActivity: number; now: number; gapMs?: number }) {
  if (!input.lastActivity) return undefined
  const due = input.lastActivity + (input.gapMs ?? RECAP_GAP_MS)
  return due > input.now ? due - input.now + 1 : undefined
}

// Client gate for a recap request: one per idle gap. A stored recap part for this activity, or a
// request already sent for it from this view, means no new request (the server dedupes across views).
export function shouldRequestRecap(input: {
  eligible: boolean
  parts: readonly unknown[]
  activity: number
  sessionID: string
  lastRequest: { sessionID: string; lastActivity: number } | undefined
}) {
  if (!input.eligible) return false
  if (hasRecapForActivity(input.parts, input.activity)) return false
  return !(input.lastRequest?.sessionID === input.sessionID && input.lastRequest.lastActivity === input.activity)
}
