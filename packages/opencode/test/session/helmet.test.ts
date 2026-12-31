import { describe, expect, test } from "bun:test"
import { helmet, HELMET_MARKER } from "../../src/session/helmet"

describe("helmet", () => {
  test("covers the lifecycle and stays small", () => {
    const text = helmet()
    expect(text.startsWith(HELMET_MARKER)).toBe(true)
    for (const word of ["checkpoint", "rebuild", "loop-guard", "inbox", "cron", "spend cap", "session ask", "hordecode` skill"])
      expect(text).toContain(word)
    // Permission rules are not the user's agreement.
    expect(text).toContain("the user's own request for it in this conversation")
    expect(text.length).toBeLessThan(6000)
  })
})
