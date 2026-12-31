import { expect, test } from "bun:test"
import { thinkingLabel } from "../src/context/thinking"

test("the running reasoning line counts the time after five seconds", () => {
  expect(thinkingLabel(null, 0, 4_999)).toBe("Thinking")
  expect(thinkingLabel(null, 0, 5_000)).toBe("Thinking · 5s")
  expect(thinkingLabel("Plan", 0, 192_400)).toBe("Thinking: Plan · 3m 12s")
  expect(thinkingLabel("Plan", undefined, 192_400)).toBe("Thinking: Plan")
  expect(thinkingLabel(null, 10_000, 0)).toBe("Thinking")
})
