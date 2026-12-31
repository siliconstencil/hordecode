import { expect, test } from "bun:test"
import { hideFromChildren, withoutCredentials } from "@opencode-ai/core/util/credential-env"

// A key the product had to export for a provider SDK must not reach agent commands; a user's own export stays.
test("a credential the product exported is hidden from child environments, the user's own is not", () => {
  const env = { AICORE_SERVICE_KEY: "injected", USER_EXPORT: "kept" }
  expect(withoutCredentials({ ...env }).USER_EXPORT).toBe("kept")
  hideFromChildren("AICORE_SERVICE_KEY")
  expect(withoutCredentials({ ...env })).toEqual({ USER_EXPORT: "kept" })
})
