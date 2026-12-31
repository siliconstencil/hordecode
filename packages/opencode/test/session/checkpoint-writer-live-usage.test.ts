import { describe, expect, it } from "bun:test"
import { parseUsage } from "../../src/session/llm/usage"

describe("checkpoint writer usage parsing", () => {
  it("distinguishes a present zero cache field from a missing cache field", () => {
    const zero = parseUsage({
      inputTokens: 100,
      outputTokens: 20,
      inputTokenDetails: { cacheReadTokens: 0 },
      raw: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 0 } },
    })
    expect(zero).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: 0,
      cachedFieldPresent: true,
    })

    const missing = parseUsage({
      inputTokens: 100,
      outputTokens: 20,
      inputTokenDetails: { cacheReadTokens: 0 },
      raw: { prompt_tokens: 100, completion_tokens: 20 },
    })
    expect(missing).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cachedInputTokens: undefined,
      cachedFieldPresent: false,
    })
  })

  it("reads cached tokens from raw provider usage shapes", () => {
    const deepseek = parseUsage({
      inputTokens: 1000,
      outputTokens: 50,
      inputTokenDetails: { cacheReadTokens: 800 },
      raw: { prompt_tokens_details: { cached_tokens: 800 } },
    })
    expect(deepseek.cachedInputTokens).toBe(800)
    expect(deepseek.cachedFieldPresent).toBe(true)

    const opencode = parseUsage({
      inputTokens: 1000,
      outputTokens: 50,
      inputTokenDetails: { cacheReadTokens: 700 },
      raw: { opencode: { tokens: { cache_read: 700 } } },
    })
    expect(opencode.cachedInputTokens).toBe(700)
    expect(opencode.cachedFieldPresent).toBe(true)
  })
})
