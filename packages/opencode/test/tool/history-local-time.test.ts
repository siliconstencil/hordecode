import { describe, expect, test } from "bun:test"
import { localStamp } from "../../src/tool/history"

describe("history tool local time", () => {
  test("local wall clock with offset, not UTC ISO", () => {
    const ms = new Date(2026, 11, 24, 19, 9, 26).getTime()
    const s = localStamp(ms)
    expect(s.startsWith("2026-12-24 19:09:26 ")).toBe(true)
    expect(s).toMatch(/ [+-]\d\d:\d\d$/)
    expect(s).not.toContain("Z")
  })
  test("month prefix is the local month", () => {
    expect(localStamp(new Date(2026, 0, 1, 0, 30).getTime()).slice(0, 7)).toBe("2026-01")
  })
})
