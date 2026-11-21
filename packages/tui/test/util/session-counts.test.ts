import { describe, expect, test } from "bun:test"
import { createCountsRefresher, parseSessionCounts } from "../../src/util/session-counts"

describe("parseSessionCounts", () => {
  test("accepts the server shape", () => {
    expect(parseSessionCounts({ turns: 2, steps: 7, createdAt: 1700000000000 })).toEqual({
      turns: 2,
      steps: 7,
      createdAt: 1700000000000,
    })
  })

  test("accepts a null first-message time", () => {
    expect(parseSessionCounts({ turns: 0, steps: 0, createdAt: null })).toEqual({
      turns: 0,
      steps: 0,
      createdAt: null,
    })
  })

  test("rejects a body without numeric counters", () => {
    expect(parseSessionCounts({ turns: "2", steps: 7, createdAt: 1 })).toBeUndefined()
    expect(parseSessionCounts(undefined)).toBeUndefined()
  })
})

describe("createCountsRefresher", () => {
  test("coalesces concurrent refreshes for one session", async () => {
    let calls = 0
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const values: string[] = []
    const refresher = createCountsRefresher({
      load: async (sessionID) => {
        calls++
        await gate
        return { turns: 2, steps: 7, createdAt: 1 }
      },
      onValue: (sessionID, value) => values.push(`${sessionID}:${value.steps}`),
    })

    const a = refresher.refresh("ses_a")
    const b = refresher.refresh("ses_a")
    release()
    await Promise.all([a, b])

    expect(calls).toBe(1)
    expect(values).toEqual(["ses_a:7"])
    expect(refresher.get("ses_a")).toEqual({ turns: 2, steps: 7, createdAt: 1 })
  })

  test("keeps the previous value when a refresh fails", async () => {
    let fail = false
    const refresher = createCountsRefresher({
      load: async () => {
        if (fail) throw new Error("offline")
        return { turns: 1, steps: 1, createdAt: 1 }
      },
      onValue: () => {},
    })

    await refresher.refresh("ses_a")
    fail = true
    await refresher.refresh("ses_a")

    expect(refresher.get("ses_a")).toEqual({ turns: 1, steps: 1, createdAt: 1 })
  })
})
