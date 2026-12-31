import { Overflow } from "@opencode-ai/core/session/overflow"
import type { Theme } from "../context/theme"
import type { RGBA } from "@opentui/core"

// Minimal shape the TUI actually passes in (the SDK message tokens). We accept
// `unknown` at the boundary and narrow here so call sites never import core types.
type Tokens = {
  input: number
  output: number
  reasoning: number
  cache: { read: number; write: number }
}

export interface ContextUsage {
  tokens: number
  limit: number
  usable: number
  percent: number | null
  pressure: 0 | 1 | 2 | 3
  // Hordecode G2: the configured compaction window (compaction.max_context or /context-limit)
  // when it is below the model window, else null. `percent` stays over the model window.
  cap: number | null
}

export function contextUsage(input: {
  tokens: unknown
  model: unknown
  config: unknown
}): ContextUsage {
  const t = input.tokens as Tokens
  const tokens = t.input + t.output + t.reasoning + t.cache.read + t.cache.write

  // Overflow.contextWindow parameter types extracted from function signature
  const cfg = input.config as Parameters<typeof Overflow.contextWindow>[0]["cfg"]
  // Overflow.contextWindow model parameter and Overflow.contextPressureLevel model match
  const model = input.model as Parameters<typeof Overflow.contextWindow>[0]["model"]
  const limit = model.limit?.context ?? 0
  const window = Overflow.contextWindow({ cfg, model })
  const usable = window.usable
  const cap = window.source === "config" && window.effective < window.hard ? window.effective : null

  if (!limit || limit <= 0) return { tokens, limit: 0, usable: 0, percent: null, pressure: 0, cap: null }
  if (tokens <= 0) return { tokens: 0, limit, usable, percent: null, pressure: 0, cap }

  const percent = Math.round((tokens / limit) * 100)
  const pressure = Overflow.contextPressureLevel({
    cfg,
    tokens: input.tokens as Parameters<typeof Overflow.contextPressureLevel>[0]["tokens"],
    model,
  })
  return { tokens, limit, usable, percent, pressure, cap }
}

export function pressureColor(theme: Pick<Theme, "error" | "warning" | "success" | "info">, pressure: 0 | 1 | 2 | 3): RGBA {
  if (pressure >= 3) return theme.error
  if (pressure === 2) return theme.warning
  if (pressure === 1) return theme.info
  return theme.success
}

const NO_TOKENS = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

/**
 * Hordecode-own: the answer that tells how full the context is, with its token count. A compaction summary counts the
 * request that was compacted, not the new context, so its size is zero (unknown) until the next answer. A failed
 * compaction changed nothing and is skipped.
 */
export function contextAnswer<
  M extends { role: "assistant"; tokens: Tokens; summary?: boolean; finish?: string; error?: unknown } | { role: "user" },
>(messages: ReadonlyArray<M>): { message: Extract<M, { role: "assistant" }>; tokens: Tokens } | undefined {
  const message = messages.findLast(
    (item): item is Extract<M, { role: "assistant" }> =>
      item.role === "assistant" &&
      // A finished summary counts also when the provider reported no usage for it.
      (item.summary ? !item.error && (item.tokens.output > 0 || !!item.finish) : item.tokens.output > 0),
  )
  if (!message) return undefined
  return { message, tokens: message.summary ? NO_TOKENS : message.tokens }
}
