import { describe, expect, test } from "bun:test"
import {
  COUNTER_KV_KEY,
  counterLabel,
  cycleCounter,
  nextCounterMode,
  parseCounterMode,
} from "../../src/feature-plugins/sidebar/telemetry"

describe("telemetry counter label", () => {
  const counts = { turns: 2, steps: 7 }

  test("defaults to the combined form with the telemetry separator", () => {
    expect(counterLabel(counts, "both")).toBe("2 turns · 7 steps")
  })

  test("renders turns only", () => {
    expect(counterLabel(counts, "turns")).toBe("2 turns")
  })

  test("renders steps only", () => {
    expect(counterLabel(counts, "steps")).toBe("7 steps")
  })

  test("cycles combined -> turns -> steps -> combined", () => {
    expect(nextCounterMode("both")).toBe("turns")
    expect(nextCounterMode("turns")).toBe("steps")
    expect(nextCounterMode("steps")).toBe("both")
  })

  test("reads back only known persisted modes", () => {
    expect(parseCounterMode("steps")).toBe("steps")
    expect(parseCounterMode("turns")).toBe("turns")
    expect(parseCounterMode("garbage")).toBe("both")
    expect(parseCounterMode(undefined)).toBe("both")
  })

  test("persists the cycled mode under the TUI kv key", () => {
    const values = new Map<string, "both" | "turns" | "steps">()
    const kv = {
      get: (key: string, fallback: "both" | "turns" | "steps") => values.get(key) ?? fallback,
      set: (key: string, value: "both" | "turns" | "steps") => values.set(key, value),
    }
    const next = cycleCounter(kv, "both")
    expect(next).toBe("turns")
    expect(values.get(COUNTER_KV_KEY)).toBe("turns")
    expect(parseCounterMode(kv.get(COUNTER_KV_KEY, "both"))).toBe("turns")
  })
})
