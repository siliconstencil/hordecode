import { describe, expect, test } from "bun:test"
import { ProviderError } from "@/provider/error"

describe("provider stream errors", () => {
  test("retries provider stream errors without a code", () => {
    const messages = [
      "The model is currently at capacity due to high demand. Please try again in a few minutes, or use a higher service tier for priority processing: https://docs.x.ai/developers/advanced-api-usage/priority-processing",
      "The model is temporarily unavailable.",
    ]

    for (const message of messages)
      expect(
        ProviderError.parseStreamError({
          type: "error",
          error: { message },
        }),
      ).toEqual({
        type: "api_error",
        message,
        isRetryable: true,
        responseBody: JSON.stringify({ type: "error", error: { message } }),
      })
  })
})

// Hordecode: MiMo 2ee08a10 -- a bare context_window_exceeded code/type is
// context overflow, not a generic api error (r7 B-8).
describe("context overflow classification", () => {
  test("parseStreamError maps context_window_exceeded", () => {
    expect(
      ProviderError.parseStreamError({ type: "error", error: { code: "context_window_exceeded", message: "too long" } }),
    ).toMatchObject({ type: "context_overflow" })
  })

  test("parseAPICallError maps context_window_exceeded in code and type, and length_exceeded in type", () => {
    const bodies = [
      { error: { code: "context_window_exceeded", message: "too long" } },
      { error: { type: "context_window_exceeded", message: "too long" } },
      { error: { code: "context_length_exceeded", message: "too long" } },
      { error: { type: "context_length_exceeded", message: "too long" } },
    ]
    for (const body of bodies) {
      const error = {
        message: "bad request",
        statusCode: 400,
        responseBody: JSON.stringify(body),
        isRetryable: false,
        url: "",
        requestBodyValues: {},
        responseHeaders: {},
      }
      expect(ProviderError.parseAPICallError({ providerID: "test" as never, error: error as never }).type      ).toBe(
        "context_overflow",
      )
    }
  })
})

// Hordecode: SSE row 4 -- payload and media rejections are distinct from context
// overflow, so they must never trigger compaction.
describe("payload and media classification", () => {
  const apiError = (input: { message: string; statusCode?: number; responseBody?: string }) =>
    ({
      message: input.message,
      statusCode: input.statusCode,
      responseBody: input.responseBody,
      isRetryable: false,
      url: "",
      requestBodyValues: {},
      responseHeaders: {},
    }) as never

  test("bare 413 without an overflow message is payload_too_large", () => {
    const parsed = ProviderError.parseAPICallError({
      providerID: "test" as never,
      error: apiError({ message: "bad request", statusCode: 413 }),
    })
    expect(parsed.type).toBe("payload_too_large")
    expect(parsed.message).toContain("Reduce the request size")
  })

  test("413 with a context overflow message stays context_overflow", () => {
    const parsed = ProviderError.parseAPICallError({
      providerID: "test" as never,
      error: apiError({ message: "prompt is too long: 210000 tokens > 200000 maximum", statusCode: 413 }),
    })
    expect(parsed.type).toBe("context_overflow")
  })

  test("request entity too large keeps the existing context_overflow classification", () => {
    const parsed = ProviderError.parseAPICallError({
      providerID: "test" as never,
      error: apiError({ message: "413 Request Entity Too Large", statusCode: 413 }),
    })
    expect(parsed.type).toBe("context_overflow")
  })

  test("a payload phrase is payload_too_large", () => {
    const parsed = ProviderError.parseAPICallError({
      providerID: "test" as never,
      error: apiError({ message: "payload too large", statusCode: 413 }),
    })
    expect(parsed.type).toBe("payload_too_large")
  })

  test("too_many_images code is media_limit", () => {
    const parsed = ProviderError.parseAPICallError({
      providerID: "test" as never,
      error: apiError({
        message: "bad request",
        statusCode: 400,
        responseBody: JSON.stringify({ error: { code: "too_many_images", message: "bad request" } }),
      }),
    })
    expect(parsed.type).toBe("media_limit")
    expect(parsed.message).toContain("Remove some image")
  })

  test("a 413 media message is media_limit, not payload_too_large", () => {
    const parsed = ProviderError.parseAPICallError({
      providerID: "test" as never,
      error: apiError({ message: "too many images in request", statusCode: 413 }),
    })
    expect(parsed.type).toBe("media_limit")
  })
})
