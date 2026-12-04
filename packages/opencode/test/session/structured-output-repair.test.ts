import { describe, expect, test } from "bun:test"
import { structuredOutputAction } from "../../src/session/structured-output-repair"

describe("structuredOutputAction", () => {
  const base = { formatType: "json_schema", structured: undefined, retries: 0, retryCount: 2 }

  test("repairs an invalid structured answer below the retry cap", () => {
    expect(structuredOutputAction(base)).toBe("continue")
  })

  test("fails at the retry cap", () => {
    expect(structuredOutputAction({ ...base, retries: 2 })).toBe("fail")
  })

  test("ignores a non-json schema", () => {
    expect(structuredOutputAction({ ...base, formatType: "text" })).toBe("ignore")
  })

  test("ignores a successful or already-failed answer", () => {
    expect(structuredOutputAction({ ...base, structured: { ok: true } })).toBe("ignore")
    expect(structuredOutputAction({ ...base, error: {} })).toBe("ignore")
  })
})
