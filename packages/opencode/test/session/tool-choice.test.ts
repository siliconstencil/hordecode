import { expect, test } from "bun:test"
import { SessionToolChoice } from "../../src/session/tool-choice"

test("only a refusal of a forced choice is learned, once per model", () => {
  const model = { providerID: "p", id: "m" }
  const refusal = "`tool_choice: required` is not supported by this endpoint."
  expect(SessionToolChoice.learnRefusal(model, "auto", refusal)).toBe(false)
  expect(SessionToolChoice.learnRefusal(model, undefined, refusal)).toBe(false)
  expect(SessionToolChoice.learnRefusal(model, "required", "model is not supported")).toBe(false)
  expect(SessionToolChoice.effective(model, "required")).toBe("required")
  expect(SessionToolChoice.learnRefusal(model, "required", refusal)).toBe(true)
  expect(SessionToolChoice.learnRefusal(model, "required", refusal)).toBe(false)
  expect(SessionToolChoice.effective(model, "required")).toBeUndefined()
  expect(SessionToolChoice.effective(model, "none")).toBe("none")
  expect(SessionToolChoice.effective({ providerID: "p", id: "other" }, "required")).toBe("required")
  expect(SessionToolChoice.effective({ providerID: "meta", id: "x" }, "none")).toBeUndefined()
})
