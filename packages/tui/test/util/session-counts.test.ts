import { describe, expect, test } from "bun:test"
import { countsRefreshReason, createCountsRefresher, parseSessionCounts } from "../../src/util/session-counts"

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
  test("coalesces concurrent refreshes into one follow-up load", async () => {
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
    refresher.refresh("ses_a")
    release()
    await a
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(calls).toBe(2)
    expect(values).toEqual(["ses_a:7", "ses_a:7"])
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

  test("a request during a load runs exactly one more load after it", async () => {
    let calls = 0
    const gates: Array<() => void> = []
    const refresher = createCountsRefresher({
      load: async () => {
        calls++
        await new Promise<void>((resolve) => gates.push(resolve))
        return { turns: calls, steps: calls, createdAt: 1 }
      },
      onValue: () => {},
    })

    const first = refresher.refresh("ses_a")
    refresher.refresh("ses_a")
    refresher.refresh("ses_a")
    gates[0]!()
    await first
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(calls).toBe(2)
    gates[1]!()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(calls).toBe(2)
    expect(refresher.get("ses_a")).toEqual({ turns: 2, steps: 2, createdAt: 1 })
  })

  test("an untouched load does not run a trailing load", async () => {
    let calls = 0
    const refresher = createCountsRefresher({
      load: async () => {
        calls++
        return { turns: 1, steps: 1, createdAt: 1 }
      },
      onValue: () => {},
    })

    await refresher.refresh("ses_a")
    expect(calls).toBe(1)
  })
})

describe("countsRefreshReason", () => {
  const seen = new Set<string>()

  test("refreshes when a user message is first seen", () => {
    expect(countsRefreshReason({ id: "u1", role: "user", completed: false, existed: false }, seen)).toBe("user")
  })

  test("does not refresh for an update of an existing user message", () => {
    expect(countsRefreshReason({ id: "u1", role: "user", completed: false, existed: true }, seen)).toBeUndefined()
  })

  test("refreshes once when an assistant message first completes", () => {
    expect(countsRefreshReason({ id: "a1", role: "assistant", completed: true, existed: true }, seen)).toBe(
      "assistant",
    )
    expect(countsRefreshReason({ id: "a1", role: "assistant", completed: true, existed: true }, seen)).toBeUndefined()
  })

  test("does not refresh for an assistant message still streaming", () => {
    expect(
      countsRefreshReason({ id: "a2", role: "assistant", completed: false, existed: true }, seen),
    ).toBeUndefined()
  })
})
