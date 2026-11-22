import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"

describe("v1 config dream/distill schema", () => {
  it("parses dream and distill fields from raw JSON", () => {
    const raw = {
      dream: { auto: false, interval_days: 3 },
      distill: { auto: true },
    }
    const decoded = Schema.decodeUnknownSync(ConfigV1.Info)(raw)
    expect(decoded.dream?.auto).toBe(false)
    expect(decoded.dream?.interval_days).toBe(3)
    expect(decoded.distill?.auto).toBe(true)
  })

  it("parses session interval and resource caps", () => {
    const raw = {
      dream: { auto: true, session_interval: 3, token_cap: 1234, wall_time_ms: 5678 },
      distill: { auto: true, session_interval: 9, token_cap: 4321, wall_time_ms: 8765 },
    }
    const decoded = Schema.decodeUnknownSync(ConfigV1.Info)(raw)
    expect(decoded.dream?.session_interval).toBe(3)
    expect(decoded.dream?.token_cap).toBe(1234)
    expect(decoded.dream?.wall_time_ms).toBe(5678)
    expect(decoded.distill?.session_interval).toBe(9)
    expect(decoded.distill?.token_cap).toBe(4321)
    expect(decoded.distill?.wall_time_ms).toBe(8765)
  })
})
