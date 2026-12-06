import { createHash } from "node:crypto"

export const LOOP_STREAK_TRIGGER_COUNT = 3

type Part = { type: string; text?: string; tool?: string; state?: { input?: unknown } }

export function normalizeReasoningForStreak(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^(let me |i'll |i will |let's )/i, "")
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null"
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]"
  const keys = Object.keys(value as Record<string, unknown>).sort()
  return (
    "{" +
    keys.map((k) => JSON.stringify(k) + ":" + stableStringify((value as Record<string, unknown>)[k])).join(",") +
    "}"
  )
}

export function reasonHash(parts: readonly Part[]): string {
  const joined = parts
    .filter((part) => part.type === "reasoning")
    .map((part) => part.text ?? "")
    .join("")
  const text = normalizeReasoningForStreak(joined)
  if (!text) return ""
  return createHash("sha256").update(text).digest("hex").slice(0, 16)
}

export function toolSignature(parts: readonly Part[]): string {
  const segments = parts
    .filter((part) => part.type === "tool")
    .map((part) => `tool:${part.tool}:${stableStringify(part.state?.input ?? {})}`)
  if (segments.length === 0) return ""
  return segments.join("\n")
}

// FORK_DELTA: MiMo v0.1.16 session/prompt/loop-streak.ts:44-53
export function streakKey(parts: readonly Part[]): string {
  const reason = reasonHash(parts)
  if (reason) return `reason:${reason}`
  const tools = toolSignature(parts)
  if (!tools) return ""
  return `tool:${tools}`
}

export type StreakEntry = { id: string; key: string }

// FORK_DELTA: MiMo v0.1.16 session/prompt/loop-streak.ts:69-95 (text-injection part only)
export function detectStreak(
  entries: readonly StreakEntry[],
  triggerCount: number = LOOP_STREAK_TRIGGER_COUNT,
): { key: string; length: number } | undefined {
  if (triggerCount < 2 || entries.length < triggerCount) return undefined
  const tail = entries.slice(-triggerCount)
  const key = tail[tail.length - 1]!.key
  if (!key) return undefined
  if (!tail.every((entry) => entry.key === key)) return undefined
  let start = entries.length - 1
  while (start > 0 && entries[start - 1]!.key === key) start--
  return { key, length: entries.length - start }
}

export * as LoopStreak from "./loop-streak"
