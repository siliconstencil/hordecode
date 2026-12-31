import { afterEach, describe, expect, setSystemTime, test } from "bun:test"
import { goLevel, goLimitLabel, goRows, formatReset } from "../../src/util/go-usage"

afterEach(() => setSystemTime())

const go = {
  rolling: { percent: 12, limited: false, resetsAt: Date.UTC(2026, 11, 14, 18) },
  weekly: { percent: 75, limited: false, resetsAt: Date.UTC(2026, 11, 20) },
  monthly: { percent: 100, limited: true, resetsAt: Date.UTC(2027, 0, 1) },
}

describe("util.go-usage", () => {
  test("names the three windows in order", () => {
    expect(goRows(go).map((row) => [row.label, row.percent, row.limited])).toEqual([
      ["5 hour", 12, false],
      ["Weekly", 75, false],
      ["Monthly", 100, true],
    ])
  })

  test("a refused window is danger whatever its percent; 70 warns, 90 is danger", () => {
    expect(goLevel({ percent: 12, limited: false, resetsAt: 0 })).toBe("ok")
    expect(goLevel({ percent: 70, limited: false, resetsAt: 0 })).toBe("warning")
    expect(goLevel({ percent: 90, limited: false, resetsAt: 0 })).toBe("danger")
    expect(goLevel({ percent: 40, limited: true, resetsAt: 0 })).toBe("danger")
  })

  test("shows the short Go limit label only for a Go model with a limited window", () => {
    expect(goLimitLabel("opencode-go", go)).toBe("Go limit reached")
    expect(
      goLimitLabel("opencode-go", {
        rolling: { percent: 12, limited: false, resetsAt: 0 },
        weekly: { percent: 75, limited: false, resetsAt: 0 },
        monthly: { percent: 90, limited: false, resetsAt: 0 },
      }),
    ).toBeUndefined()
    expect(goLimitLabel("anthropic", go)).toBeUndefined()
    expect(goLimitLabel(undefined, go)).toBeUndefined()
  })

  // From opencode 2.2.5 packages/tui/src/util/usage-limits.ts formatReset.
  test("writes resets the way limits read", () => {
    setSystemTime(new Date(2026, 9, 24, 9))
    expect(formatReset(new Date(2026, 9, 24, 17).getTime())).toBe("5:00 PM today")
    expect(formatReset(new Date(2026, 10, 1).getTime())).toBe("Nov 1")
    expect(formatReset(new Date(2026, 9, 31, 19).getTime())).toBe("Oct 31, 7:00 PM")
  })
})
