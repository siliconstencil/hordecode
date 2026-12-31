import { describe, expect, test } from "bun:test"
import { catchUpLogText } from "../../src/session/session"

describe("cron catch-up log wording", () => {
  test("the log records a requested fire, not a running catch-up", () => {
    const text = catchUpLogText('Scheduled task "nightly-a" missed its run at 2026-12-24 03:00 -08:00; running one catch-up now.')
    expect(text).toBe('Scheduled task "nightly-a" missed its run at 2026-12-24 03:00 -08:00; one catch-up fire requested.')
    expect(text).not.toContain("running")
  })
})
