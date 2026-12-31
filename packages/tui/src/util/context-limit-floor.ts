import { Overflow } from "@opencode-ai/core/session/overflow"

type Tokens = { input: number; output: number; reasoning: number; cache: { read: number; write: number } }

// Hordecode G4: the floor below which a /context-limit value compacts on every turn. The usable
// window under `value` (the value minus the output/compaction reserves, Overflow.contextWindow)
// must stay above the session start load: the prompt sent with the first reply (system prompt,
// tools, first user turn). No upstream counterpart: opencode 1.19.6 has no /context-limit dialog.
export function startLoad(messages: ReadonlyArray<{ role: string; tokens?: Tokens }>): number {
  const first = messages.find((item) => item.role === "assistant" && item.tokens && item.tokens.input + item.tokens.cache.read > 0)
  if (!first?.tokens) return 0
  return first.tokens.input + first.tokens.cache.read + first.tokens.cache.write
}

export function limitCheck(input: { value: number; cfg: unknown; model: unknown; load: number }) {
  const cfg = (input.cfg ?? {}) as { compaction?: Record<string, unknown> }
  const model = input.model as Parameters<typeof Overflow.contextWindow>[0]["model"]
  const window = Overflow.contextWindow({
    cfg: { ...cfg, compaction: { ...cfg.compaction, max_context: input.value } } as never,
    model,
  })
  const reserved = window.effective - window.usable
  // Core ignores a value at or below the reserves (overflow.ts budget) and measures the
  // full window instead, so such a value is reported as ignored rather than checked as a limit.
  // A value at or above the model window is ignored too: no limit applies.
  const ignoredAs: "reserves" | "window" | undefined =
    window.source === "config" || input.value <= 0 || window.hard === 0
      ? undefined
      : input.value < window.hard
        ? "reserves"
        : "window"
  const ignored = ignoredAs !== undefined
  // The smallest value whose usable window still holds the start load.
  const floor = reserved + input.load
  return {
    usable: window.usable,
    floor,
    reserved,
    hard: window.hard,
    ignored,
    ignoredAs,
    low: !ignored && window.usable <= input.load,
  }
}
