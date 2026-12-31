import { describe, expect, test } from "bun:test"
import { hasLiveWork, INFLIGHT_TOOL_FALLBACK_MS, INFLIGHT_MODEL_MAX_MS, TOOL_DEADLINE_GRACE_MS } from "../src/stuck-liveness"
import { toolDeadlineMs } from "../src/stuck-evidence"
import events from "./fixtures/stuck-field-events.json"

const base = { ownedByThisInstance: true, liveChildren: 0 }

describe("hasLiveWork", () => {
  test("running bash keeps a silent child alive", () => {
    expect(hasLiveWork({ ...base, tool: { name: "bash", ageMs: 12 * 60_000 } })).toBe(true)
  })
  test("a tool counts as live only until its own deadline plus grace", () => {
    const deadlineMs = 600_000
    expect(hasLiveWork({ ...base, tool: { name: "bash", ageMs: deadlineMs + TOOL_DEADLINE_GRACE_MS, deadlineMs } })).toBe(true)
    expect(hasLiveWork({ ...base, tool: { name: "bash", ageMs: deadlineMs + TOOL_DEADLINE_GRACE_MS + 1, deadlineMs } })).toBe(false)
  })
  test("a tool without a deadline keeps the fallback cap", () => {
    expect(hasLiveWork({ ...base, tool: { name: "question", ageMs: INFLIGHT_TOOL_FALLBACK_MS } })).toBe(true)
    expect(hasLiveWork({ ...base, tool: { name: "question", ageMs: INFLIGHT_TOOL_FALLBACK_MS + 1 } })).toBe(false)
  })
  test("tool deadlines come from the call input", () => {
    expect(toolDeadlineMs("bash", { timeout: 2_400_000 })).toBe(2_400_000)
    expect(toolDeadlineMs("bash", {})).toBe(120_000)
    expect(toolDeadlineMs("supervisor", { operation: { action: "wait", timeout_ms: 540_000 } })).toBe(540_000)
    expect(toolDeadlineMs("supervisor", { operation: { action: "wait" } })).toBe(600_000)
    expect(toolDeadlineMs("supervisor", { operation: { action: "spawn" } })).toBeUndefined()
    expect(toolDeadlineMs("webfetch", { timeout: 500 })).toBe(120_000)
    expect(toolDeadlineMs("question", {})).toBeUndefined()
  })
  test("wait needs a live child", () => {
    expect(hasLiveWork({ ...base, tool: { name: "supervisor", ageMs: 6 * 60_000 } })).toBe(false)
    expect(hasLiveWork({ ...base, liveChildren: 1, tool: { name: "supervisor", ageMs: 6 * 60_000 } })).toBe(true)
  })
  test("running model response suppresses until its cap", () => {
    expect(hasLiveWork({ ...base, modelAgeMs: 6 * 60_000 })).toBe(true)
    expect(hasLiveWork({ ...base, modelAgeMs: INFLIGHT_MODEL_MAX_MS + 1 })).toBe(false)
  })
  test("no evidence stays stuck", () => {
    expect(hasLiveWork(base)).toBe(false)
  })
  test("a row owned by another instance is never suppressed", () => {
    expect(hasLiveWork({ ownedByThisInstance: false, liveChildren: 2, tool: { name: "bash", ageMs: 1000 } })).toBe(false)
  })
})

// Offline replay of the 30 day field events (ids and derived evidence only, no message text).
describe("field replay", () => {
  const verdicts = (events as any[]).map((e) => ({
    truth: e.truth as "TP" | "FP",
    flagged: !hasLiveWork({
      ownedByThisInstance: !e.ownerDead,
      liveChildren: e.childSessions,
      tool: e.tool ? { name: e.tool, ageMs: e.toolAgeMs, deadlineMs: toolDeadlineMs(e.tool, e.toolInput) } : undefined,
      modelAgeMs: e.modelAgeMs ?? undefined,
    }),
  }))
  test("false positive rate falls under 10%", () => {
    const flagged = verdicts.filter((v) => v.flagged)
    const fp = flagged.filter((v) => v.truth === "FP").length
    console.log(`replay total=${verdicts.length} flagged=${flagged.length} fp=${fp} tp=${flagged.length - fp} fpRate=${(fp / flagged.length).toFixed(3)}`)
    expect(fp / flagged.length).toBeLessThan(0.1)
  })
  test("dead-owner true positives stay detected", () => {
    const dead = (events as any[]).filter((e) => e.truth === "TP" && e.ownerDead)
    expect(dead.length).toBeGreaterThan(0)
    expect(dead.every((e) => verdicts[(events as any[]).indexOf(e)].flagged)).toBe(true)
  })
})
