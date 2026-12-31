import { describe, expect, test } from "bun:test"
import { liveness } from "../src/stuck-evidence"
import type { StuckEvidence } from "../src/stuck-liveness"

const now = 100_000_000
const MIN = 60_000
const row = (quietMs: number, over: Record<string, unknown> = {}) =>
  ({
    sessionID: "ses_child",
    status: "running",
    instanceID: "me",
    lastActivityTime: now - quietMs,
    time: { created: now - 60 * MIN, updated: now },
    ...over,
  }) as unknown as Parameters<typeof liveness>[0]
const saw = (evidence: Partial<StuckEvidence>) => () => ({ ownedByThisInstance: true, liveChildren: 0, ...evidence })
const verdict = (quietMs: number, evidence: Partial<StuckEvidence>, over?: Record<string, unknown>) =>
  liveness(row(quietMs, over), { now, instanceID: "me", read: saw(evidence) })

describe("one liveness verdict", () => {
  test("a child inside a long command is progressing, however long it is quiet", () => {
    const bash = { tool: { name: "bash", ageMs: 12 * MIN, deadlineMs: 20 * MIN } }
    expect(verdict(8 * MIN, bash)).toBe("progressing")
    expect(verdict(12 * MIN, bash)).toBe("progressing")
  })
  test("a parent waiting on a working child is progressing; on a dead one it is not", () => {
    const wait = { tool: { name: "supervisor", ageMs: 7 * MIN, deadlineMs: 10 * MIN } }
    expect(verdict(7 * MIN, { ...wait, liveChildren: 1 })).toBe("progressing")
    expect(verdict(7 * MIN, wait)).toBe("stalled")
  })
  test("a command past its own deadline, or silence without any work, is stalled", () => {
    expect(verdict(8 * MIN, { tool: { name: "bash", ageMs: 8 * MIN, deadlineMs: 2 * MIN } })).toBe("stalled")
    expect(verdict(8 * MIN, {})).toBe("stalled")
  })
  test("work of another process, a finished row and a failing read keep the age verdict", () => {
    const bash = { tool: { name: "bash", ageMs: MIN, deadlineMs: 20 * MIN } }
    expect(verdict(8 * MIN, bash, { instanceID: "other" })).toBe("stalled")
    expect(verdict(8 * MIN, bash, { status: "idle", lastOutcome: "failure" })).toBe("failure")
    const broken = () => {
      throw new Error("db busy")
    }
    expect(liveness(row(8 * MIN), { now, instanceID: "me", read: broken })).toBe("stalled")
  })
  test("the database is read only for a quiet row", () => {
    let reads = 0
    const read = () => (reads++, { ownedByThisInstance: true, liveChildren: 0 })
    liveness(row(MIN), { now, instanceID: "me", read })
    expect(reads).toBe(0)
  })
})
