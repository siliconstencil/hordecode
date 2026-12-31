import { describe, expect, test } from "bun:test"
import {
  AuthenticationReason,
  HttpContext,
  HttpRequestDetails,
  HttpResponseDetails,
  InvalidRequestReason,
  LLMError,
  ProviderInternalReason,
  QuotaExceededReason,
  RateLimitReason,
  TransportReason,
} from "@opencode-ai/llm"
import { classifyError } from "../../../src/session/advisor/chain"

const http = (status: number) =>
  new HttpContext({
    request: new HttpRequestDetails({ method: "POST", url: "https://x", headers: {} }),
    response: new HttpResponseDetails({ status, headers: {} }),
  })
const wrap = (reason: ConstructorParameters<typeof LLMError>[0]["reason"]) =>
  new LLMError({ module: "LLM", method: "stream", reason })

describe("classifyError", () => {
  test("credit or quota exhausted is permanent", () => {
    const c = classifyError(wrap(new QuotaExceededReason({ message: "Provider request failed with HTTP 429: insufficient_quota" })))
    expect(c.permanent).toBe(true)
    expect(c.reason).toBe("quota or credit exhausted")
  })
  test("401 and 403 are permanent", () => {
    expect(classifyError(wrap(new AuthenticationReason({ message: "m", kind: "invalid" }))).permanent).toBe(true)
    expect(classifyError(wrap(new AuthenticationReason({ message: "m", kind: "insufficient-permissions" }))).reason).toBe("not authorized (401/403)")
  })
  test("404 is permanent, other invalid requests are not", () => {
    expect(classifyError(wrap(new InvalidRequestReason({ message: "m", http: http(404) }))).permanent).toBe(true)
    expect(classifyError(wrap(new InvalidRequestReason({ message: "m", http: http(400) }))).permanent).toBe(false)
  })
  test("429 rate limit, 5xx and transport are transient", () => {
    expect(classifyError(wrap(new RateLimitReason({ message: "m", retryAfterMs: 1000 }))).permanent).toBe(false)
    expect(classifyError(wrap(new ProviderInternalReason({ message: "m", status: 503 }))).permanent).toBe(false)
    expect(classifyError(wrap(new TransportReason({ message: "m" }))).permanent).toBe(false)
  })
  test("a timeout is transient", () => {
    const c = classifyError({ _tag: "TimeoutError", message: "Timed out" })
    expect(c).toEqual({ permanent: false, reason: "timed out" })
  })
  test("message-only provider errors are classified by their text", () => {
    expect(classifyError(new Error("You exceeded your current quota, check your billing")).permanent).toBe(true)
    expect(classifyError(new Error("HTTP 401 Unauthorized")).permanent).toBe(true)
    expect(classifyError(new Error("model foo does not exist (404)")).permanent).toBe(true)
    expect(classifyError(new Error("upstream connect error")).permanent).toBe(false)
  })
  test("the reason never carries keys or bodies", () => {
    const c = classifyError(new Error("boom Bearer sk-secret-123 " + "x".repeat(500)))
    expect(c.reason).not.toContain("sk-secret-123")
    expect(c.reason.length).toBeLessThanOrEqual(80)
  })
})
