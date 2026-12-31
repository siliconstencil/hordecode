import { APICallError } from "ai"
import { STATUS_CODES } from "http"
import { iife } from "@opencode-ai/core/util/iife"
import type { ProviderV2 } from "@opencode-ai/core/provider"
import { isContextOverflow } from "@opencode-ai/llm"

export class HeaderTimeoutError extends Error {
  public override readonly name = "ProviderHeaderTimeoutError"

  constructor(public readonly ms: number) {
    super(`Provider response headers timed out after ${ms}ms`)
  }
}

export class ResponseStreamError extends Error {
  public override readonly name = "ProviderResponseStreamError"

  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

function isOpenAiErrorRetryable(e: APICallError) {
  const status = e.statusCode
  if (!status) return e.isRetryable
  // openai sometimes returns 404 for models that are actually available
  return status === 404 || e.isRetryable
}

// Providers not reliably handled in this function:
// - z.ai: can accept overflow silently (needs token-count/context-window checks)
function message(providerID: ProviderV2.ID, e: APICallError) {
  return iife(() => {
    const msg = e.message
    if (msg === "") {
      if (e.responseBody) return e.responseBody
      if (e.statusCode) {
        const err = STATUS_CODES[e.statusCode]
        if (err) return err
      }
      return "Unknown error"
    }

    if (!e.responseBody || (e.statusCode && msg !== STATUS_CODES[e.statusCode])) {
      return msg
    }

    try {
      const body = JSON.parse(e.responseBody)
      // try to extract common error message fields
      const errMsg = body.message || body.error || body.error?.message
      if (errMsg && typeof errMsg === "string") {
        return `${msg}: ${errMsg}`
      }
    } catch {}

    // If responseBody is HTML (e.g. from a gateway or proxy error page),
    // provide a human-readable message instead of dumping raw markup
    if (/^\s*<!doctype|^\s*<html/i.test(e.responseBody)) {
      if (e.statusCode === 401) {
        return "Unauthorized: request was blocked by a gateway or proxy. Your authentication token may be missing or expired — try running `hordecode auth login <your provider URL>` to re-authenticate."
      }
      if (e.statusCode === 403) {
        return "Forbidden: request was blocked by a gateway or proxy. You may not have permission to access this resource — check your account and provider settings."
      }
      return msg
    }

    return `${msg}: ${e.responseBody}`
  }).trim()
}

function json(input: unknown) {
  if (typeof input === "string") {
    try {
      const result = JSON.parse(input)
      if (result && typeof result === "object") return result
      return undefined
    } catch {
      return undefined
    }
  }
  if (typeof input === "object" && input !== null) {
    return input
  }
  return undefined
}

export type ParsedStreamError =
  | {
      type: "context_overflow"
      message: string
      responseBody: string
    }
  | {
      type: "api_error"
      message: string
      isRetryable: boolean
      responseBody: string
    }

export function parseStreamError(input: unknown): ParsedStreamError | undefined {
  const raw = json(input)
  const body = typeof raw?.message === "string" ? (json(raw.message) ?? raw) : raw
  if (!body) return

  const responseBody = JSON.stringify(body)
  if (body.type !== "error") return

  switch (body?.error?.code) {
    // Hordecode: MiMo 2ee08a10 (provider/error.ts:328) -- bare context_window_exceeded is overflow.
    case "context_length_exceeded":
    case "context_window_exceeded":
      return {
        type: "context_overflow",
        message: "Input exceeds context window of this model",
        responseBody,
      }
    case "insufficient_quota":
      return {
        type: "api_error",
        message: "Quota exceeded. Check your plan and billing details.",
        isRetryable: false,
        responseBody,
      }
    case "usage_not_included":
      return {
        type: "api_error",
        message: "To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.",
        isRetryable: false,
        responseBody,
      }
    case "invalid_prompt":
      return {
        type: "api_error",
        message: typeof body?.error?.message === "string" ? body?.error?.message : "Invalid prompt.",
        isRetryable: false,
        responseBody,
      }
    case "server_is_overloaded":
    case "server_error":
      return {
        type: "api_error",
        message: typeof body?.error?.message === "string" ? body?.error?.message : "Server error.",
        isRetryable: true,
        responseBody,
      }
  }

  return {
    type: "api_error",
    message: typeof body?.error?.message === "string" ? body.error.message : "Server error.",
    isRetryable: true,
    responseBody,
  }
}

// Hordecode: SSE row 4 -- payload and media phrases ported from the 2.5.0
// provider-error classifier. A rejection must be reported as itself, never as
// context overflow, so it cannot trigger compaction.
const payloadPatterns = [
  /request entity too large/i,
  /payload too large/i,
  /request too large/i,
  /\bdecoded body exceeds \d+ bytes\b/i,
  /\brequest bodies must be at most \d+(?:\.\d+)?\s*(?:b|bytes|kb|kib|mb|mib|gb|gib)\b/i,
  /\bmessage size \(\d+ bytes\) exceeds [\d.]+\s*mb limit\b/i,
  /\brequest body(?: is)? too large\b/i,
  /\brequest size exceeds the limit of\b/i,
  /\bexceeds the body size limit\b/i,
  /\brequest exceeds the maximum (?:size|number of bytes)\b/i,
  /\buse a smaller request size\b/i,
]
const mediaLimitCodes = new Set(["too_many_images", "too_many_videos", "too_many_pdfs", "too_many_audios"])
const mediaLimitPatterns = [
  /\btoo many images\b/i,
  /\btoo many pdfs\b/i,
  /\btoo many videos\b/i,
  /\btoo many audios\b/i,
  /\btoo much media\b/i,
  /\b(?:image|pdf|video|audio) count exceeds (?:the )?(?:max|maximum|limit)\b/i,
]
const throttlingPatterns = [
  /^(throttling error|service unavailable):/i,
  /rate limit/i,
  /too many requests/i,
  /max[_ ]tokens must be less than/i,
  /too many tokens(?: per day)?, please wait/i,
]
const isPayloadTooLarge = (text: string) => payloadPatterns.some((pattern) => pattern.test(text))
const isMediaLimit = (text: string) => mediaLimitPatterns.some((pattern) => pattern.test(text))
const isThrottling = (text: string) => throttlingPatterns.some((pattern) => pattern.test(text))
const payloadTooLargeMessage =
  "Request payload is too large for the provider. Reduce the request size: remove or shrink attachments, shorten the conversation history, or lower the output token limit."
const mediaLimitMessage =
  "Too much media in the request for the provider. Remove some image, audio, video, or PDF attachments or send a smaller file."

export type ParsedAPICallError =
  | {
      type: "context_overflow"
      message: string
      responseBody?: string
    }
  | {
      type: "payload_too_large"
      message: string
      statusCode?: number
      responseBody?: string
    }
  | {
      type: "media_limit"
      message: string
      statusCode?: number
      responseBody?: string
    }
  | {
      type: "api_error"
      message: string
      statusCode?: number
      isRetryable: boolean
      responseHeaders?: Record<string, string>
      responseBody?: string
      metadata?: Record<string, string>
    }

export function parseAPICallError(input: { providerID: ProviderV2.ID; error: APICallError }): ParsedAPICallError {
  const m = message(input.providerID, input.error)
  const body = json(input.error.responseBody)
  const status = input.error.statusCode
  const code = typeof body?.error?.code === "string" ? body.error.code : undefined
  const throttling = isThrottling(m)

  // Hordecode: the existing overflow patterns win first. Some providers phrase a
  // payload rejection and a context overflow the same way ("request entity too
  // large"); the fork contract keeps those as overflow so compaction still runs.
  // Hordecode: MiMo 2ee08a10 (provider/error.ts:377) -- code and type of both overflow names.
  if (
    isContextOverflow(m) ||
    code === "context_length_exceeded" ||
    code === "context_window_exceeded" ||
    body?.error?.type === "context_length_exceeded" ||
    body?.error?.type === "context_window_exceeded"
  ) {
    return {
      type: "context_overflow",
      message: m,
      responseBody: input.error.responseBody,
    }
  }

  if (
    (status === undefined || status === 400 || status === 413 || status === 422) &&
    !throttling &&
    ((code !== undefined && mediaLimitCodes.has(code)) || isMediaLimit(m))
  ) {
    return { type: "media_limit", message: mediaLimitMessage, statusCode: status, responseBody: input.error.responseBody }
  }

  if (
    status !== 429 &&
    !throttling &&
    ((code !== undefined && (code === "request_too_large" || code === "user_request_timeout")) || isPayloadTooLarge(m))
  ) {
    return {
      type: "payload_too_large",
      message: payloadTooLargeMessage,
      statusCode: status,
      responseBody: input.error.responseBody,
    }
  }

  if (status === 413) {
    return {
      type: "payload_too_large",
      message: payloadTooLargeMessage,
      statusCode: status,
      responseBody: input.error.responseBody,
    }
  }

  const metadata = input.error.url ? { url: input.error.url } : undefined
  return {
    type: "api_error",
    message: m,
    statusCode: input.error.statusCode,
    isRetryable: input.providerID.startsWith("openai") ? isOpenAiErrorRetryable(input.error) : input.error.isRetryable,
    responseHeaders: input.error.responseHeaders,
    responseBody: input.error.responseBody,
    metadata,
  }
}

export * as ProviderError from "./error"
