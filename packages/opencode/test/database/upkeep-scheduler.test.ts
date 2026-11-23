import { describe, expect, test } from "bun:test"
import { UpkeepScheduler } from "@/database/upkeep"

describe("UpkeepScheduler", () => {
  test("holds every cycle for two minutes after process start", () => {
    const start = 1_000_000
    expect(UpkeepScheduler.inStartupGrace(start, start + 119_999)).toBe(true)
    expect(UpkeepScheduler.inStartupGrace(start, start + 120_000)).toBe(false)
  })
})
