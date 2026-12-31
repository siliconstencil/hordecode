import { describe, expect, test } from "bun:test"
import { duration } from "../../src/util/locale"

const HOUR = 3600000
const DAY = 86400000

describe("duration", () => {
  test("keeps sub-day formatting", () => {
    expect(duration(500)).toBe("500ms")
    expect(duration(1500)).toBe("1.5s")
    expect(duration(2 * 60000 + 3000)).toBe("2m 3s")
    expect(duration(5 * HOUR + 2 * 60000)).toBe("5h 2m")
  })

  test("breaks whole days into a day and hour remainder", () => {
    expect(duration(DAY)).toBe("1d 0h")
    expect(duration(DAY + HOUR)).toBe("1d 1h")
    expect(duration(2 * DAY + 3 * HOUR)).toBe("2d 3h")
  })
})
