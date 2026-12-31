import { describe, expect, test } from "bun:test"
import { assistantErrorBody, formatSubagentRetry } from "../../src/routes/session"

describe("tui failover notices", () => {
  test("shows the classified quota message with its reset text", () => {
    const error = {
      name: "APIError",
      data: {
        message: "Usage limit reached. It will reset in 15 minutes.",
        statusCode: 429,
        isRetryable: true,
        metadata: { retryClass: "quota", resetAt: "123" },
      },
    }
    expect(assistantErrorBody(error as never)).toBe("Usage limit reached. It will reset in 15 minutes.")
  })

  test("keeps the generic rate-limit wording for an unclassified 429", () => {
    const error = {
      name: "APIError",
      data: { message: "Too Many Requests", statusCode: 429, isRetryable: true },
    }
    expect(assistantErrorBody(error as never)).toBe("The provider is rate limiting. Please wait a moment and try again.")
  })

  test("shows attempt max on subagent retry rows", () => {
    expect(formatSubagentRetry(2, "Rate limited by provider", 8)).toBe(
      "Retrying (attempt 2/8) · Rate limited by provider",
    )
  })
})
