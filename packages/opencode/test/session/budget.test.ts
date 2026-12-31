import { describe, expect, test } from "bun:test"
import {
  alreadyStopped,
  atLeast,
  budgetStopText,
  claimReminder,
  dailyReminderText,
  dailyStopText,
  effectiveLimit,
  formatLimit,
  localDayStart,
  raiseLimit,
  softReminderText,
  spendQuestion,
  stricterCap,
} from "../../src/session/budget"

describe("spend reminder text", () => {
  test("names the tree, the spend and the limit", () => {
    expect(softReminderText({ cost: 0.8, tokens: 0 }, 1)).toBe(
      "Spend: this session tree has used $0.8000 of its $1.00 limit.",
    )
  })

  test("the stop text is a clear budget error", () => {
    expect(budgetStopText({ cost: 1.2, tokens: 0 }, 1)).toContain("Budget exhausted")
  })
})

// A cap under one cent printed as $0.00.
describe("formatLimit", () => {
  test("whole-cent limits keep two decimals, finer limits keep their digits", () => {
    expect(formatLimit(1)).toBe("1.00")
    expect(formatLimit(0.5)).toBe("0.50")
    expect(formatLimit(0.03)).toBe("0.03")
    expect(formatLimit(0.003)).toBe("0.003")
    expect(formatLimit(0.0125)).toBe("0.0125")
    expect(softReminderText({ cost: 0.0025, tokens: 0 }, 0.003)).toBe(
      "Spend: this session tree has used $0.0025 of its $0.003 limit.",
    )
    expect(budgetStopText({ cost: 0.004, tokens: 0 }, 0.003)).toContain("of its $0.003 limit")
  })
})

describe("atLeast", () => {
  test("an exactly-at-threshold cost reaches the limit", () => {
    expect(atLeast(1.5, 1.5)).toBe(true)
    expect(atLeast(1.2, 1.5 * 0.8)).toBe(true)
    expect(atLeast(1.8, 1.5)).toBe(true)
  })

  test("a cost below the threshold stays below it", () => {
    expect(atLeast(1.4999, 1.5)).toBe(false)
    expect(atLeast(1.1999, 1.5 * 0.8)).toBe(false)
  })

  test("rounding noise does not push an exact cost below its limit", () => {
    // 0.1 + 0.2 is 0.30000000000000004; the tree total needs to reach 0.3.
    expect(atLeast(0.1 + 0.2, 0.3)).toBe(true)
  })
})

describe("claimReminder", () => {
  test("claims once per tree and cap, then silently declines", () => {
    expect(claimReminder("root-a", 1)).toBe(true)
    expect(claimReminder("root-a", 1)).toBe(false)
    expect(claimReminder("root-b", 1)).toBe(true)
    expect(claimReminder("root-a", 2)).toBe(true)
  })
})

describe("daily spend text", () => {
  test("names today's installation spend and the daily limit", () => {
    expect(dailyReminderText(0.8, 1)).toBe(
      "Spend: this installation has used $0.8000 of its $1.00 daily limit today.",
    )
  })

  test("the daily stop text is a clear budget error", () => {
    expect(dailyStopText(1.2, 1)).toContain("Budget exhausted")
  })
})

describe("localDayStart", () => {
  test("returns local midnight at or before the instant", () => {
    const noon = new Date(2026, 11, 12, 12, 30, 15, 250).getTime()
    const start = localDayStart(noon)
    expect(new Date(start).getHours()).toBe(0)
    expect(new Date(start).getMinutes()).toBe(0)
    expect(new Date(start).getDate()).toBe(12)
    expect(start).toBeLessThanOrEqual(noon)
  })

  test("local midnight is its own day start", () => {
    const midnight = new Date(2026, 11, 12, 0, 0, 0, 0).getTime()
    expect(localDayStart(midnight)).toBe(midnight)
  })

  test("the last millisecond of a day still belongs to that day", () => {
    const last = new Date(2026, 11, 12, 23, 59, 59, 999).getTime()
    expect(localDayStart(last)).toBe(new Date(2026, 11, 12).getTime())
    expect(localDayStart(last + 1)).toBe(new Date(2026, 11, 13).getTime())
  })
})

describe("stricterCap", () => {
  test("no configured cap yields none", () => {
    expect(stricterCap([])).toBeUndefined()
  })

  test("the cap closest to its limit wins", () => {
    const tree = { kind: "tree" as const, key: "tree:r", limit: 1.5, cost: 1.4 }
    const daily = { kind: "daily" as const, key: "daily:0", limit: 5, cost: 1.4 }
    expect(stricterCap([tree, daily])).toBe(tree)
    expect(stricterCap([tree, { ...daily, cost: 4.9 }])).toEqual({ ...daily, cost: 4.9 })
  })
})

describe("daily reminder claim", () => {
  test("fires once per threshold per local day", () => {
    const day = `daily:${localDayStart(new Date(2026, 11, 12, 9).getTime())}`
    expect(claimReminder(day, 5)).toBe(true)
    expect(claimReminder(day, 5)).toBe(false)
    const next = `daily:${localDayStart(new Date(2026, 11, 13, 9).getTime())}`
    expect(claimReminder(next, 5)).toBe(true)
  })
})

describe("raised limit", () => {
  test("adds to the configured cap for one tree only", () => {
    expect(effectiveLimit("root-c", 1)).toBe(1)
    expect(raiseLimit("root-c", 1, 5)).toBe(6)
    expect(effectiveLimit("root-c", 1)).toBe(6)
    expect(effectiveLimit("root-d", 1)).toBe(1)
  })
})

// The exhausted line repeated on every later over-cap turn and on reopen.
describe("alreadyStopped", () => {
  const stopped = (id: string, text: string) => ({
    info: { id, role: "assistant", error: { name: "UnknownError", data: { message: text } } },
  })
  test("a second over-cap turn at the same limit is not a new notice", () => {
    const history = [stopped("m1", budgetStopText({ cost: 0.0583, tokens: 0 }, 0.05))]
    expect(alreadyStopped(history, "m2", "tree", 0.05)).toBe(true)
  })
  test("the first stop, a raised limit and the other cap each get their notice", () => {
    expect(alreadyStopped([], "m1", "tree", 0.05)).toBe(false)
    const history = [stopped("m1", budgetStopText({ cost: 0.0583, tokens: 0 }, 0.05))]
    expect(alreadyStopped(history, "m1", "tree", 0.05)).toBe(false)
    expect(alreadyStopped(history, "m2", "tree", 5.05)).toBe(false)
    expect(alreadyStopped(history, "m2", "daily", 0.05)).toBe(false)
    const daily = [stopped("m1", dailyStopText(2.1, 2))]
    expect(alreadyStopped(daily, "m2", "daily", 2)).toBe(true)
  })
  test("a daily stop from an earlier day does not silence today's", () => {
    const yesterday = { info: { ...stopped("m1", dailyStopText(2.1, 2)).info, time: { created: 1_000 } } }
    expect(alreadyStopped([yesterday], "m2", "daily", 2, 2_000)).toBe(false)
    const today = { info: { ...yesterday.info, time: { created: 3_000 } } }
    expect(alreadyStopped([today], "m2", "daily", 2, 2_000)).toBe(true)
  })
})

describe("spendQuestion", () => {
  test("Stop is the first option, so a bare Enter never raises the cap", () => {
    for (const kind of ["tree", "daily"] as const) {
      const q = spendQuestion(kind, 0.0061, 0.006)
      expect(q.options[0]?.label).toBe("Stop")
      expect(q.options[1]?.label).toBe("Raise limit by $5")
      expect(q.options).toHaveLength(2)
    }
  })
})
