import { describe, expect, test } from "bun:test"
import { outputLengthAction } from "../../src/session/output-length"

describe("outputLengthAction", () => {
  const base = { finish: "length", hasClientTool: false, continuations: 0, limit: 3 }

  test("continues a length stop below the limit", () => {
    expect(outputLengthAction(base)).toBe("continue")
  })

  test("fails at the limit", () => {
    expect(outputLengthAction({ ...base, continuations: 3 })).toBe("fail")
  })

  test("ignores a non-length stop", () => {
    expect(outputLengthAction({ ...base, finish: "stop" })).toBe("ignore")
  })

  test("ignores a step with an error, a summary, or a client tool", () => {
    expect(outputLengthAction({ ...base, error: {} })).toBe("ignore")
    expect(outputLengthAction({ ...base, summary: true })).toBe("ignore")
    expect(outputLengthAction({ ...base, hasClientTool: true })).toBe("ignore")
  })
})
