import { describe, expect, test } from "bun:test"
import { cronLabel, cronStatus, shortLocalTime } from "../../src/feature-plugins/sidebar/cron-status"

const now = new Date(2026, 11, 24, 12, 0, 0).getTime()
const at = (h: number, m: number, day = 24) => new Date(2026, 11, day, h, m, 0).getTime()
const base = { id: "c1", cron: "*/5 * * * *", prompt: "p" }

describe("sidebar cron status", () => {
  test("next run and last run in local time", () => {
    expect(cronStatus({ ...base, nextRunAt: at(12, 5), lastFiredAt: at(11, 55) }, now)).toEqual({
      text: "next 12:05, last ran 11:55",
      level: "muted",
    })
  })
  test("retry pending is a warning with the local retry time", () => {
    expect(cronStatus({ ...base, retryAt: at(12, 10), lastError: "boom" }, now)).toEqual({
      text: "failed, retry 12:10",
      level: "warning",
    })
  })
  test("disabled after failures is an error", () => {
    expect(cronStatus({ ...base, failedAt: at(11, 0), attempts: 3 }, now)).toEqual({
      text: "disabled after 3 failures",
      level: "error",
    })
  })
  test("a missed recurring run shows last failed", () => {
    expect(
      cronStatus({ ...base, lastFiredAt: at(10, 0), lastMissedAt: at(11, 0), lastError: "x", nextRunAt: at(13, 0) }, now)
        .text,
    ).toBe("next 13:00, last failed 11:00")
  })
  test("other days carry the date", () => {
    expect(shortLocalTime(at(9, 3, 25), now)).toBe("12-25 09:03")
  })
  test("nothing known gives no text", () => {
    expect(cronStatus(base, now).text).toBe("")
  })
})

describe("loop label", () => {
  test("a loop shows its interval, not the UTC fire fields", () => {
    expect(cronLabel({ id: "l1", cron: "31 6 * * *", prompt: "p", kind: "loop", intervalSeconds: 60 })).toBe("loop every 60s")
    expect(cronLabel({ id: "l1", cron: "31 6 * * *", prompt: "p", kind: "loop", intervalSeconds: 300 })).toBe("loop every 5m")
    expect(cronLabel({ id: "l1", cron: "31 6 * * *", prompt: "p", kind: "loop" })).toBe("loop")
  })
  test("a cron job keeps its expression", () => {
    expect(cronLabel({ id: "c1", cron: "*/5 * * * *", prompt: "p" })).toBe("*/5 * * * *")
  })
})
