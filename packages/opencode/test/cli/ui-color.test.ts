import { expect, test } from "bun:test"
import { colored } from "../../src/cli/ui"

test("line output has color only on a terminal without NO_COLOR", () => {
  expect(colored({}, true)).toBe(true)
  expect(colored({}, false)).toBe(false)
  expect(colored({}, undefined)).toBe(false)
  expect(colored({ NO_COLOR: "1" }, true)).toBe(false)
  expect(colored({ NO_COLOR: "" }, true)).toBe(true)
  expect(colored({ FORCE_COLOR: "1" }, false)).toBe(true)
  expect(colored({ FORCE_COLOR: "1", NO_COLOR: "1" }, true)).toBe(false)
})
