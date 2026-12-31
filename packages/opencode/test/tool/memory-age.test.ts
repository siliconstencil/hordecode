import { describe, expect, test } from "bun:test"
import { ageLabel } from "../../src/tool/memory"

describe("memory hit age (area plan item 1)", () => {
  const now = 100 * 86_400_000
  test("labels", () => {
    expect(ageLabel(undefined, now)).toBe("unknown")
    expect(ageLabel(now - 3_600_000, now)).toBe("today")
    expect(ageLabel(now - 3 * 86_400_000, now)).toBe("3d ago")
    expect(ageLabel(now - 95 * 86_400_000, now)).toBe("3mo ago")
  })
})
