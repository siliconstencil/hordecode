import { describe, expect, test } from "bun:test"
import {
  RECAP_GAP_MS,
  hasRecapForActivity,
  isRecapDue,
  lastActivity,
  recapEligible,
  recapLastActivity,
} from "../../src/util/recap"

const now = 10_000_000

describe("return recap helpers", () => {
  test("treats a gap of 15 minutes or more as due", () => {
    expect(isRecapDue({ lastActivity: now - RECAP_GAP_MS + 1, now })).toBe(false)
    expect(isRecapDue({ lastActivity: now - RECAP_GAP_MS, now })).toBe(true)
    expect(isRecapDue({ lastActivity: now - RECAP_GAP_MS - 1, now })).toBe(true)
  })

  test("uses the latest completion or creation time, falling back to session update", () => {
    expect(
      lastActivity(
        [
          { time: { created: 100, completed: 300 } },
          { time: { created: 400 } },
          { time: { created: 350, completed: undefined } },
        ],
        50,
      ),
    ).toBe(400)
    expect(lastActivity([], 50)).toBe(50)
  })

  test("shows once per gap for root main idle sessions and honors opt-out", () => {
    const base = {
      enabled: true,
      isRoot: true,
      isMainAgent: true,
      working: false,
      pendingAssistant: false,
      lastActivity: now - RECAP_GAP_MS,
      now,
    }
    expect(recapEligible(base)).toBe(true)
    expect(recapEligible({ ...base, enabled: false })).toBe(false)
    expect(recapEligible({ ...base, isRoot: false })).toBe(false)
    expect(recapEligible({ ...base, isMainAgent: false })).toBe(false)
    expect(recapEligible({ ...base, working: true })).toBe(false)
    expect(recapEligible({ ...base, pendingAssistant: true })).toBe(false)
    expect(recapEligible({ ...base, now: now - 1 })).toBe(false)
  })

  test("recognizes stored recap notes keyed by last activity", () => {
    const note = { metadata: { recap: { lastActivity: 500 } } }
    expect(recapLastActivity(note)).toBe(500)
    expect(recapLastActivity({ metadata: { advisor: { note: "x" } } })).toBeUndefined()
    expect(hasRecapForActivity([note], 500)).toBe(true)
    expect(hasRecapForActivity([note], 499)).toBe(false)
    expect(hasRecapForActivity([{ metadata: { recap: { lastActivity: "500" } } }], 500)).toBe(false)
    expect(hasRecapForActivity([], 500)).toBe(false)
  })
})
