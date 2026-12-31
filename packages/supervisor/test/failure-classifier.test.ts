// The supervisor classifies a settled child-turn error after the turn already ran the live
// loop's retry ladder. The live loop is opencode V1 (packages/core/src/session/prompt.ts
// header: the core V2 loop retired), so the oracle must be the classifier that loop used.
// A plan refusal on 5xx is retryable to core (status >= 500) but terminal to the live
// classifier (packages/opencode/test/session/retry.test.ts:362).
import { describe, expect, test } from "bun:test"
import { classifyAssistantError } from "../src/spawn"

const planRefusal503 = {
  name: "APIError",
  data: {
    message: "Model flint-40b-free isn't included in OpenCode Go",
    statusCode: 503,
    isRetryable: true,
    responseBody:
      '{"type":"error","error":{"type":"invalid_request_error","message":"Model flint-40b-free isn\'t included in OpenCode Go"}}',
  },
}

describe("classifyAssistantError", () => {
  test("uses the injected classifier for a plan refusal that core would retry", () => {
    const live = classifyAssistantError(planRefusal503, () => false)
    expect(live).toEqual({ kind: "other", retryable: false, name: "APIError" })
  })

  test("keeps a genuinely transient error retryable", () => {
    const transient = classifyAssistantError({ name: "APIError", data: { statusCode: 503 } }, () => true)
    expect(transient).toEqual({ kind: "transient", retryable: true, name: "APIError" })
  })

  test("reports a quota stop with its reset time", () => {
    const quota = classifyAssistantError(
      {
        name: "APIError",
        data: {
          message: "Usage limit reached",
          isRetryable: false,
          metadata: { retryClass: "quota", resetAt: "123456" },
        },
      },
      () => false,
    )
    expect(quota).toEqual({ kind: "quota", retryable: false, name: "APIError", resetAt: "123456" })
  })
})
