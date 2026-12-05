import { describe, expect, test } from "bun:test"
import {
  SUBAGENT_WAIT_TIMEOUT_MS,
  subagentWaitAction,
  subagentWaitReminder,
} from "../../src/session/subagent-wait"

const base = {
  mainAgent: true,
  activeIds: ["sup-1"],
  startedAt: 0,
  now: SUBAGENT_WAIT_TIMEOUT_MS,
  alreadyInjected: false,
}

describe("subagent-wait", () => {
  test("injects once the deadline passes with an active subagent", () => {
    expect(subagentWaitAction(base)).toBe("inject")
    const reminder = subagentWaitReminder(base.activeIds)
    expect(reminder).toContain("sup-1")
    expect(reminder).toContain("does not mean the supervisor stopped")
    expect(reminder).toContain("supervisor status")
    expect(reminder).toContain("turnCount")
    expect(reminder).toContain("lastTurnTime")
    expect(reminder).not.toContain("actor")
    expect(reminder).not.toContain("executionState")
  })

  test("does not inject before the deadline", () => {
    expect(subagentWaitAction({ ...base, now: SUBAGENT_WAIT_TIMEOUT_MS - 1 })).toBe("none")
  })

  test("does not inject without an active subagent", () => {
    expect(subagentWaitAction({ ...base, activeIds: [] })).toBe("none")
  })

  test("does not inject for a child agent or after the first injection", () => {
    expect(subagentWaitAction({ ...base, mainAgent: false })).toBe("none")
    expect(subagentWaitAction({ ...base, alreadyInjected: true })).toBe("none")
  })
})
