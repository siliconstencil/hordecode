import { describe, expect, test } from "bun:test"
import { recentRootSessionIDs, workflowPollDelay, workflowStatusLabel } from "../../src/component/dialog-workflows"

describe("workflow dialog polling", () => {
  test("1 s for five minutes, then a bounded backoff (never stops while a run is active)", () => {
    expect(workflowPollDelay(0)).toBe(1000)
    expect(workflowPollDelay(299)).toBe(1000)
    expect(workflowPollDelay(301)).toBe(1500)
    expect(workflowPollDelay(10_000)).toBe(10_000)
  })
  test("a run settled by the boot sweep reads interrupted", () => {
    expect(workflowStatusLabel({ status: "failed", error: "interrupted: the process exited" })).toBe("interrupted")
    expect(workflowStatusLabel({ status: "failed", error: "boom" })).toBe("failed")
    expect(workflowStatusLabel({ status: "running" })).toBe("running")
  })
})

describe("home workflow sessions", () => {
  test("lists root sessions newest first, capped", () => {
    const sessions = [
      { id: "a", time: { updated: 1 } },
      { id: "child", parentID: "a", time: { updated: 9 } },
      { id: "b", time: { updated: 5 } },
      { id: "c", parentID: null, time: { updated: 3 } },
    ]
    expect(recentRootSessionIDs(sessions)).toEqual(["b", "c", "a"])
    expect(recentRootSessionIDs(sessions, 2)).toEqual(["b", "c"])
  })
})
