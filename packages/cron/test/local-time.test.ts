import { describe, expect, test } from "bun:test"
import { localTime } from "../src/scheduler"

describe("cron notice times", () => {
  test("print local wall time with the zone offset, not UTC ISO", () => {
    const d = new Date(2026, 11, 24, 14, 5, 0)
    const text = localTime(d.getTime())
    expect(text.startsWith("2026-12-24 14:05 ")).toBe(true)
    expect(text).toMatch(/ [+-]\d\d:\d\d$/)
    expect(text).not.toContain("T")
  })
})
