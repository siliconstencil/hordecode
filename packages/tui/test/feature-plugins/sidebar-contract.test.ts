import { describe, expect, test } from "bun:test"
import { contractStatusLine } from "../../src/feature-plugins/sidebar/contract"

const base = { id: "ctr_1", objective: "ship", passed: 1, total: 2, reentries: 0, unattended: false }

describe("sidebar contract status (UXEYE G12)", () => {
  test("active shows criteria progress, re-entries and unattended", () => {
    expect(contractStatusLine({ ...base, status: "active" })).toEqual({ tone: "active", text: "active · 1/2 criteria passed" })
    expect(contractStatusLine({ ...base, status: "active", reentries: 2, unattended: true }).text).toBe(
      "active · 1/2 criteria passed · 2 re-entries · unattended",
    )
  })
  test("finished states keep their reason visible", () => {
    expect(contractStatusLine({ ...base, passed: 2, status: "verified" })).toEqual({ tone: "success", text: "verified · 2/2 criteria passed" })
    expect(contractStatusLine({ ...base, status: "blocked", reason: "tool-call cap 50 reached" })).toEqual({
      tone: "warning",
      text: "blocked: tool-call cap 50 reached",
    })
    expect(contractStatusLine({ ...base, status: "failed", reason: "protected files changed" }).tone).toBe("error")
  })
})
