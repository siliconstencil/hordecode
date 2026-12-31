// Fleet roster tests ported from MiMo v0.1.12 session/llm.ts roster behavior.
import { describe, expect, test } from "bun:test"
import { fleetRoster, ROSTER_HEADER, ROSTER_IDLE_LIMIT } from "../../src/session/llm"

type ChildOverrides = {
  agent?: string
  lastTurnTime?: number
  status?: "pending" | "running" | "idle"
  lastOutcome?: "success" | "failure" | "cancelled"
  lastActivityTime?: number
  created?: number
  title?: string
}

const child = (sessionID: string, overrides: ChildOverrides = {}) => ({
  supervisor: {
    sessionID,
    agent: overrides.agent ?? "general",
    lastTurnTime: overrides.lastTurnTime ?? 1,
    status: overrides.status ?? "idle",
    lastOutcome: overrides.lastOutcome ?? "success",
    lastActivityTime: overrides.lastActivityTime,
    time: { created: overrides.created ?? 0, updated: 0 },
  },
  title: overrides.title ?? `child ${sessionID}`,
})

describe("fleetRoster", () => {
  test("lists active children before idle, caps idle at the limit, and filters unroutable entries", () => {
    const now = 10_000
    const idle = Array.from({ length: ROSTER_IDLE_LIMIT + 2 }, (_, index) =>
      child(`ses_idle_${index}`, { lastTurnTime: index * 10 }),
    )
    const children = [
      ...idle,
      child("ses_progress", { status: "running", lastActivityTime: now - 1_000, lastTurnTime: 5 }),
      child("ses_stalled", { status: "running", lastActivityTime: now - 7 * 60 * 1000, lastTurnTime: 6 }),
      child("ses_failed", { lastOutcome: "failure" }),
      child("ses_cancelled", { lastOutcome: "cancelled" }),
      child("ses_spawned", { agent: "checkpoint-writer", lastTurnTime: 99_999 }),
    ]

    const roster = fleetRoster(children, now)
    expect(roster).toBeDefined()
    const lines = roster!.split("\n")
    expect(lines[0]).toBe(ROSTER_HEADER)
    expect(lines.slice(1)).toEqual([
      "  ses_progress | child ses_progress | general | progressing",
      "  ses_stalled | child ses_stalled | general | stalled",
      `  ses_idle_${ROSTER_IDLE_LIMIT + 1} | child ses_idle_${ROSTER_IDLE_LIMIT + 1} | general | idle`,
      `  ses_idle_${ROSTER_IDLE_LIMIT} | child ses_idle_${ROSTER_IDLE_LIMIT} | general | idle`,
      `  ses_idle_${ROSTER_IDLE_LIMIT - 1} | child ses_idle_${ROSTER_IDLE_LIMIT - 1} | general | idle`,
      `  ses_idle_${ROSTER_IDLE_LIMIT - 2} | child ses_idle_${ROSTER_IDLE_LIMIT - 2} | general | idle`,
      `  ses_idle_${ROSTER_IDLE_LIMIT - 3} | child ses_idle_${ROSTER_IDLE_LIMIT - 3} | general | idle`,
    ])
  })

  test("returns undefined when no routable child is listed", () => {
    expect(
      fleetRoster(
        [
          child("ses_a", { lastOutcome: "failure" }),
          child("ses_b", { lastOutcome: "cancelled" }),
          child("ses_c", { agent: "checkpoint-writer" }),
        ],
        10_000,
      ),
    ).toBeUndefined()
    expect(fleetRoster([], 10_000)).toBeUndefined()
  })
})
