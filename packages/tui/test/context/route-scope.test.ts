import { describe, expect, test } from "bun:test"
import { routeAllowsSessionNotice } from "../../src/context/route-scope"

describe("session-scoped toast routing", () => {
  test("unscoped notices show on every route", () => {
    expect(routeAllowsSessionNotice({ type: "home" }, undefined)).toBe(true)
    expect(routeAllowsSessionNotice({ type: "session", sessionID: "ses_a" }, undefined)).toBe(true)
    expect(routeAllowsSessionNotice({ type: "plugin", id: "p" }, undefined)).toBe(true)
  })

  test("scoped notices show only on the owning session route", () => {
    expect(routeAllowsSessionNotice({ type: "session", sessionID: "ses_a" }, "ses_a")).toBe(true)
    expect(routeAllowsSessionNotice({ type: "session", sessionID: "ses_b" }, "ses_a")).toBe(false)
    expect(routeAllowsSessionNotice({ type: "home" }, "ses_a")).toBe(false)
    expect(routeAllowsSessionNotice({ type: "plugin", id: "p" }, "ses_a")).toBe(false)
  })
})
