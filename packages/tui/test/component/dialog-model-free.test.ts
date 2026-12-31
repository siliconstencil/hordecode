import { expect, test } from "bun:test"
import { freeLabel } from "../../src/component/dialog-model"

test("a model is called free by its price and its id, not by its price alone", () => {
  expect(freeLabel("commandcode", "stealth/glyph-cluster:free", 0)).toBe("Free")
  expect(freeLabel("opencode-go", "iceman-contributor-free", 0)).toBe("Free")
  expect(freeLabel("opencode", "big-pickle", 0)).toBe("Free")
  expect(freeLabel("some-plan", "model-in-a-plan", 0)).toBeUndefined()
  expect(freeLabel("commandcode", "x:free", 0.2)).toBeUndefined()
  expect(freeLabel("commandcode", "x:free", undefined)).toBeUndefined()
})
