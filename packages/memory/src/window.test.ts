import { describe, expect, test } from "bun:test"
import { expandContext } from "./entities"

const filler = (label: string) => `${label}: the team reviewed the earlier notes and wrote the outcome down.\n`.repeat(30)

describe("expandContext with the query", () => {
  const deep = `Payment notes.\n${filler("history")}Webhook secret rotates every 45 days by the billing owner.\n${filler("appendix")}`

  test("returns the window around a match deep in a long note", () => {
    const out = expandContext(deep, "...webhook <<secret>> rotates...", "how often does the webhook secret rotate")
    expect(out).toContain("rotates every 45 days")
    expect(out.length).toBeLessThanOrEqual(600)
  })

  test("prefers the densest run of query words over a first mention in the head", () => {
    const body = `This note mentions a webhook once.\n${filler("history")}Webhook secret rotation: every 45 days.\n${filler("tail")}`
    expect(expandContext(body, "<<webhook>>", "webhook secret rotation")).toContain("every 45 days")
  })

  test("a match at the very end still returns a full window", () => {
    const body = `${filler("history")}${filler("history")}Final: canary ratio is 7 percent.`
    const out = expandContext(body, "x", "canary ratio")
    expect(out.endsWith("7 percent.")).toBe(true)
    expect(out.length).toBeGreaterThan(400)
  })

  test("falls back to the head when no query word occurs (vector-only hit)", () => {
    expect(expandContext(deep, "Payment notes.", "zzz qqq")).toBe(expandContext(deep, "Payment notes."))
    expect(expandContext(deep, "nothing like it", "zzz qqq")).toBe(deep.slice(0, 600))
  })

  test("keeps offsets right when lower-casing would change the length", () => {
    const body = `${"İ".repeat(900)}\n${filler("history")}The rollout window opens at 09:30.\n${filler("tail")}`
    expect(expandContext(body, "x", "rollout window opens")).toContain("opens at 09:30")
  })
})
