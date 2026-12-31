export type ParsedUsage = {
  inputTokens: number | undefined
  outputTokens: number | undefined
  cachedInputTokens: number | undefined
  cachedFieldPresent: boolean
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

export function cachedFieldPresent(value: unknown): boolean {
  const raw = record(value)
  if (!raw) return false
  const details = record(raw.prompt_tokens_details)
  if (details && details.cached_tokens !== undefined && details.cached_tokens !== null) return true
  if (raw.prompt_cache_hit_tokens !== undefined && raw.prompt_cache_hit_tokens !== null) return true
  if (raw.cache_read_input_tokens !== undefined && raw.cache_read_input_tokens !== null) return true
  const opencode = record(raw.opencode)
  const tokens = record(opencode?.tokens)
  if (tokens && tokens.cache_read !== undefined && tokens.cache_read !== null) return true
  return false
}

function cachedRaw(value: unknown): number | undefined {
  const raw = record(value)
  if (!raw) return undefined
  const details = record(raw.prompt_tokens_details)
  const candidates = [
    details?.cached_tokens,
    raw.prompt_cache_hit_tokens,
    raw.cache_read_input_tokens,
    record(record(raw.opencode)?.tokens)?.cache_read,
  ]
  for (const candidate of candidates) {
    const parsed = numberValue(candidate)
    if (parsed !== undefined) return parsed
  }
  return undefined
}

export function parseUsage(value: unknown): ParsedUsage {
  const item = record(value)
  if (!item) return { inputTokens: undefined, outputTokens: undefined, cachedInputTokens: undefined, cachedFieldPresent: false }
  const present = cachedFieldPresent(item.raw)
  const normalized = numberValue(record(item.inputTokenDetails)?.cacheReadTokens ?? item.cachedInputTokens)
  return {
    inputTokens: numberValue(item.inputTokens),
    outputTokens: numberValue(item.outputTokens),
    cachedInputTokens: present ? normalized ?? cachedRaw(item.raw) : undefined,
    cachedFieldPresent: present,
  }
}
