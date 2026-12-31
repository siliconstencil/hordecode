import type { NamedError } from "@opencode-ai/core/util/error"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Cause, Clock, Duration, Effect, Schedule } from "effect"
import { iife } from "@opencode-ai/core/util/iife"
import { isRecord } from "@/util/record"

export type Err = ReturnType<NamedError["toObject"]>

export const GO_UPSELL_MESSAGE = "Free usage exceeded, subscribe to Go"
export const GO_UPSELL_URL = "https://opencode.ai/go"
export type RetryReason = "free_tier_limit" | "account_rate_limit" | (string & {})

export type Retryable = {
  message: string
  action?: {
    reason: RetryReason
    provider: string
    title: string
    message: string
    label: string
    link?: string
  }
}

export type ErrorClass = "overflow" | "permanent" | "quota" | "transient" | "capacity"

export type RetryDecision =
  | {
      kind: "retry"
      class: "transient" | "capacity"
      message: string
      action?: Retryable["action"]
      retryAfterMs?: number
    }
  | {
      kind: "stop"
      class: "overflow" | "permanent" | "quota"
      message: string
      action?: Retryable["action"]
      retryAfterMs?: number
      resetAt?: number
    }

export type TurnBudget = { spentMs: number }

export type PolicyStopReason = "quota" | "permanent" | "overflow" | "cap" | "wall" | "headless" | "no_replay"

export type PolicyStop = {
  reason: PolicyStopReason
  class: ErrorClass
  message: string
  action?: Retryable["action"]
  resetAt?: number
  retryAfterMs?: number
}

export const RETRY_INITIAL_DELAY = 2000
export const RETRY_BACKOFF_FACTOR = 2
export const RETRY_JITTER_FACTOR = 0.25
export const RETRY_MAX_DELAY_NO_HEADERS = 30_000 // 30 seconds
export const RETRY_MAX_DELAY = 2_147_483_647 // max 32-bit signed integer for setTimeout
export const RETRY_INLINE_MAX = 60_000
export const RETRY_TURN_WALL_MS = 300_000
export const RETRY_TRANSIENT_MAX_RETRIES = 8
export const RETRY_CAPACITY_MAX_ATTEMPTS = 3

// opencode 2.5.0 packages/core/src/model-retry.ts:38-60: the host name does not resolve or there is no route. No attempt
// reaches the provider, so nothing is billed, and such an outage outlasts the general allowance: its own budget, up to an
// hour. A refused connection is left out, something answered. Departure: the hour counts the waits and not the clock, so
// a laptop that slept does not come back to a spent budget.
export const RETRY_UNREACHABLE_WINDOW_MS = 3_600_000
const UNREACHABLE = /\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ENETDOWN)\b/

export const isUnreachable = (message: string) => UNREACHABLE.test(message)

const RETRYABLE_MESSAGE_PATTERNS = [
  /429|500|502|503|504|524/i,
  /rate increased too quickly|rate limit|rate-limit|rate_limit|too many requests/i,
  /overloaded|service unavailable|service_unavailable|service-unavailable|internal error|internal_error|internal server error|server error|server_error|server-error|provider returned error|provider_returned_error|provider-returned-error/i,
  /terminated|fetch failed|failed to fetch|network[-_\s]error|upstream connect|connection error|connection refused|connection lost|socket connection was closed|socket hang up|reset before headers|getaddrinfo|enotfound|eai_again|enetunreach|ehostunreach|enetdown|econnrefused|econnreset|etimedout/i,
  /^timeout$|\b(?:request|response|connection|network|stream|read) (?:timeout|timed out|time out)\b/i,
  /try your request again|retry your request|resource exhausted|resource_exhausted/i,
  /\btry again (?:later|in\b)|\b(?:currently|temporarily) at capacity\b/i,
]

// A plan or catalog refusal is permanent. Providers return it with 4xx or 5xx and
// sometimes with isRetryable set, so this check runs before the retry conditions.
const NON_RETRYABLE_MESSAGE_PATTERNS = [
  /isn't included in|is not included in|not included in/i,
  /\bmodel\b[^\n]{0,80}\b(?:isn't|is not|not)\s+(?:available|found)\b/i,
  /(?:plan|subscription|tier)[^\n]{0,60}\b(?:does not|doesn't)\s+include\b/i,
]

function matchesNonRetryableMessage(value: unknown) {
  if (typeof value !== "string") return false
  if (/temporarily|try again|overloaded|at capacity/i.test(value)) return false
  return NON_RETRYABLE_MESSAGE_PATTERNS.some((pattern) => pattern.test(value))
}

const TERMINAL_QUOTA_PATTERNS = [
  /insufficient[-_\s]?quota/i,
  /token plan usage limit/i,
  /\busage limit\b/i,
]

function matchesTerminalQuota(value: unknown) {
  if (typeof value !== "string") return false
  if (value.includes("FreeUsageLimitError") || value.includes("GoUsageLimitError")) return false
  return TERMINAL_QUOTA_PATTERNS.some((pattern) => pattern.test(value))
}

const PERMANENT_STATUS = new Set([400, 401, 403, 404, 413])

function matchesCapacity(value: unknown) {
  if (typeof value !== "string") return false
  return /overloaded|over capacity|at capacity|capacity exceeded|service[-_\s]?unavailable/i.test(value)
}

function matchesRetryableMessage(value: unknown) {
  return typeof value === "string" && RETRYABLE_MESSAGE_PATTERNS.some((pattern) => pattern.test(value))
}

function exponential(attempt: number, random: number) {
  const base = RETRY_INITIAL_DELAY * Math.pow(RETRY_BACKOFF_FACTOR, attempt - 1)
  return Math.ceil(base + base * RETRY_JITTER_FACTOR * random)
}

export function retryAfterMs(error: Err | SessionV1.APIError | undefined, now = Date.now()) {
  const headers = isRecord(error) && isRecord(error.data) ? error.data.responseHeaders : undefined
  if (!isRecord(headers)) return undefined

  const retryAfterMs = headers["retry-after-ms"]
  if (typeof retryAfterMs === "string" && retryAfterMs.length > 0) {
    const parsedMs = Number.parseFloat(retryAfterMs)
    if (Number.isFinite(parsedMs) && parsedMs >= 0) return parsedMs
  }

  const retryAfter = headers["retry-after"]
  if (typeof retryAfter !== "string" || retryAfter.length === 0) return undefined
  const parsedSeconds = Number.parseFloat(retryAfter)
  if (Number.isFinite(parsedSeconds)) {
    if (parsedSeconds < 0) return undefined
    return Math.ceil(parsedSeconds * 1000)
  }
  const parsed = Date.parse(retryAfter)
  if (!Number.isFinite(parsed)) return undefined
  const diff = parsed - now
  if (diff <= 0) return undefined
  return Math.ceil(diff)
}

export function delay(attempt: number, error?: SessionV1.APIError, random = Math.random(), now = Date.now()) {
  const headerMs = retryAfterMs(error, now)
  if (headerMs !== undefined) return Math.min(headerMs, RETRY_INLINE_MAX)
  return Math.min(exponential(attempt, random), RETRY_MAX_DELAY_NO_HEADERS)
}

function humanizeReset(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  const days = Math.floor(seconds / 86_400)
  const hours = Math.floor((seconds % 86_400) / 3_600)
  const minutes = Math.ceil((seconds % 3_600) / 60)
  const unit = (value: number, name: string) => `${value} ${name}${value === 1 ? "" : "s"}`
  if (days > 0) return hours > 0 ? `${unit(days, "day")} ${unit(hours, "hour")}` : unit(days, "day")
  if (hours > 0) return minutes > 0 ? `${unit(hours, "hour")} ${unit(minutes, "minute")}` : unit(hours, "hour")
  return minutes > 0 ? unit(minutes, "minute") : "less than a minute"
}

function resetText(ms: number | undefined) {
  if (ms === undefined) return "The reset time is unknown."
  return `It will reset in ${humanizeReset(ms)}.`
}

function withReset(message: string, ms: number | undefined) {
  const trimmed = message.trim().replace(/[.\s]+$/, "")
  return `${trimmed}. ${resetText(ms)}`
}

function quotaMessage(message: string, ms: number | undefined) {
  if (/it will reset in/i.test(message) || /reset time is unknown/i.test(message)) return message
  return withReset(message, ms)
}

function classifyNonApiError(error: Err): RetryDecision {
  const message = isRecord(error.data) && typeof error.data.message === "string" ? error.data.message : error.name
  if (matchesNonRetryableMessage(message)) return { kind: "stop", class: "permanent", message }
  if (matchesTerminalQuota(message)) return { kind: "stop", class: "quota", message: quotaMessage(message, undefined) }
  const lower = message.toLowerCase()
  if (lower.includes("too_many_requests")) return { kind: "retry", class: "transient", message: "Too Many Requests" }
  if (lower.includes("exhausted") || lower.includes("unavailable")) {
    return { kind: "retry", class: "capacity", message: "Provider is overloaded" }
  }
  if (matchesRetryableMessage(message)) {
    return { kind: "retry", class: matchesCapacity(message) ? "capacity" : "transient", message }
  }
  return { kind: "stop", class: "permanent", message }
}

// Opencode 1.19.6 packages/opencode/src/session/retry.ts:116-245 has no error classes, turn wall, or no-replay guard; fork addition.
export function classify(error: Err, provider: string, now = Date.now()): RetryDecision {
  if (SessionV1.ContextOverflowError.isInstance(error)) {
    const message = isRecord(error.data) && typeof error.data.message === "string" ? error.data.message : error.name
    return { kind: "stop", class: "overflow", message }
  }
  if (!SessionV1.APIError.isInstance(error)) return classifyNonApiError(error)

  const message = error.data.message
  if (matchesNonRetryableMessage(message) || matchesNonRetryableMessage(error.data.responseBody)) {
    return { kind: "stop", class: "permanent", message }
  }
  const status = error.data.statusCode
  const resetMs = retryAfterMs(error, now)
  const reset = resetMs === undefined ? {} : { retryAfterMs: resetMs, resetAt: now + resetMs }

  if (error.data.responseBody?.includes("FreeUsageLimitError")) {
    return {
      kind: "stop",
      class: "quota",
      message: `${GO_UPSELL_MESSAGE}. ${resetText(resetMs)} Another model or provider goes on at once (/models, /connect in the full screen).`,
      action: {
        reason: "free_tier_limit",
        provider,
        title: "Free limit reached",
        message: "Subscribe to OpenCode Go for reliable access to the best open-source models for $10/month.",
        label: "subscribe",
        link: GO_UPSELL_URL,
      },
      ...reset,
    }
  }
  if (error.data.responseBody?.includes("GoUsageLimitError")) {
    const body = parseJSON(error.data.responseBody)
    const workspace = str(body?.metadata?.workspace)
    const limitName = str(body?.metadata?.limitName)
    const actionMessage = `${limitName ? `${limitName} usage limit` : "Usage limit"} reached. ${resetText(resetMs)} To continue using this model now, enable usage from your available balance`
    const link = `https://opencode.ai/workspace/${workspace}/go`
    return {
      kind: "stop",
      class: "quota",
      message: `${actionMessage} - ${link}`,
      action: {
        reason: "account_rate_limit",
        provider,
        title: "Go limit reached",
        message: actionMessage,
        label: "open settings",
        link,
      },
      ...reset,
    }
  }
  if (status === 402 || matchesTerminalQuota(message) || matchesTerminalQuota(error.data.responseBody)) {
    return { kind: "stop", class: "quota", message: quotaMessage(message, resetMs), ...reset }
  }
  if (
    status !== undefined &&
    PERMANENT_STATUS.has(status) &&
    !matchesRetryableMessage(message) &&
    !matchesRetryableMessage(error.data.responseBody)
  ) {
    return { kind: "stop", class: "permanent", message }
  }
  if (
    !error.data.isRetryable &&
    status !== 429 &&
    !(status !== undefined && status >= 500) &&
    !matchesRetryableMessage(message) &&
    !matchesRetryableMessage(error.data.responseBody)
  ) {
    return { kind: "stop", class: "permanent", message }
  }
  const normalized = message.includes("Overloaded") ? "Provider is overloaded" : message
  const capacity = status === 503 || status === 529 || matchesCapacity(message) || matchesCapacity(error.data.responseBody)
  return {
    kind: "retry",
    class: capacity ? "capacity" : "transient",
    message: normalized,
    ...(resetMs === undefined ? {} : { retryAfterMs: resetMs }),
  }
}

export function retryable(error: Err, provider: string) {
  const decision = classify(error, provider)
  if (decision.kind !== "retry") return undefined
  if (decision.action) return { message: decision.message, action: decision.action }
  return { message: decision.message }
}

function str(value: unknown) {
  if (value === undefined || value === null) return ""
  return String(value)
}

function parseJSON(value: unknown) {
  return iife(() => {
    try {
      if (typeof value !== "string") return undefined
      return JSON.parse(value)
    } catch {
      return undefined
    }
  })
}

export function policy(opts: {
  provider: string
  parse: (error: unknown) => Err
  set: (input: {
    attempt: number
    max: number
    message: string
    action?: Retryable["action"]
    next: number
    class?: "transient" | "capacity"
  }) => Effect.Effect<void>
  onStop?: (info: PolicyStop) => Effect.Effect<void>
  headless?: boolean
  canRetry?: (error: Err) => boolean
  budget?: TurnBudget
  random?: () => number
}) {
  const budget = opts.budget ?? { spentMs: 0 }
  // Tries spent on a missing network, and the time waited in the present outage.
  const outage = { tries: 0, run: 0, waitedMs: 0 }
  return Schedule.fromStepWithMetadata(
    Effect.succeed((meta: Schedule.InputMetadata<unknown>) => {
      const error = opts.parse(meta.input)
      const decision = classify(error, opts.provider)
      const stopped = (info: PolicyStop) =>
        opts.onStop
          ? Effect.flatMap(opts.onStop(info), () => Cause.done(meta.attempt))
          : Cause.done(meta.attempt)

      if (decision.kind === "stop") {
        const reason = decision.class === "quota" ? "quota" : decision.class === "overflow" ? "overflow" : "permanent"
        return stopped({
          reason,
          class: decision.class,
          message: decision.message,
          ...(decision.action === undefined ? {} : { action: decision.action }),
          ...(decision.resetAt === undefined ? {} : { resetAt: decision.resetAt }),
          ...(decision.retryAfterMs === undefined ? {} : { retryAfterMs: decision.retryAfterMs }),
        })
      }
      if (opts.canRetry && !opts.canRetry(error)) {
        return stopped({
          reason: "no_replay",
          class: decision.class,
          message: decision.message,
          ...(decision.action === undefined ? {} : { action: decision.action }),
          ...(decision.retryAfterMs === undefined ? {} : { retryAfterMs: decision.retryAfterMs }),
        })
      }
      if (isUnreachable(decision.message)) {
        return Effect.gen(function* () {
          outage.tries++
          outage.run++
          const wait = Math.min(exponential(outage.run, opts.random?.() ?? Math.random()), RETRY_MAX_DELAY_NO_HEADERS)
          if (outage.waitedMs + wait > RETRY_UNREACHABLE_WINDOW_MS)
            return yield* stopped({ reason: "wall", class: decision.class, message: decision.message })
          outage.waitedMs += wait
          yield* opts.set({
            attempt: outage.run,
            max: Math.ceil(RETRY_UNREACHABLE_WINDOW_MS / RETRY_MAX_DELAY_NO_HEADERS) + 4,
            class: "transient",
            message: `No network connection, waiting for it (${decision.message.match(UNREACHABLE)?.[0] ?? "unreachable"})`,
            next: (yield* Clock.currentTimeMillis) + wait,
          })
          return [meta.attempt, Duration.millis(wait)] as [number, Duration.Duration]
        })
      }
      outage.run = 0
      outage.waitedMs = 0
      const attempt = meta.attempt - outage.tries
      const maxRetries = decision.class === "capacity" ? RETRY_CAPACITY_MAX_ATTEMPTS - 1 : RETRY_TRANSIENT_MAX_RETRIES
      return Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const remaining = Math.max(0, RETRY_TURN_WALL_MS - budget.spentMs)
        const headerMs = decision.retryAfterMs
        const wait =
          headerMs === undefined
            ? delay(attempt, SessionV1.APIError.isInstance(error) ? error : undefined, opts.random?.() ?? Math.random(), now)
            : headerMs
        if (headerMs !== undefined && headerMs > RETRY_INLINE_MAX && opts.headless) {
          if (opts.onStop) {
            yield* opts.onStop({
              reason: "headless",
              class: decision.class,
              message: withReset(decision.message, headerMs),
              ...(decision.action === undefined ? {} : { action: decision.action }),
              resetAt: now + headerMs,
              retryAfterMs: headerMs,
            })
          }
          return yield* Cause.done(meta.attempt)
        }
        if (headerMs !== undefined && headerMs > RETRY_INLINE_MAX && headerMs > remaining) {
          if (opts.onStop) {
            yield* opts.onStop({
              reason: "wall",
              class: decision.class,
              message: withReset(decision.message, headerMs),
              ...(decision.action === undefined ? {} : { action: decision.action }),
              resetAt: now + headerMs,
              retryAfterMs: headerMs,
            })
          }
          return yield* Cause.done(meta.attempt)
        }
        if (headerMs === undefined && wait > remaining) {
          if (opts.onStop) {
            yield* opts.onStop({
              reason: "wall",
              class: decision.class,
              message: withReset(decision.message, wait),
              ...(decision.action === undefined ? {} : { action: decision.action }),
              resetAt: now + wait,
            })
          }
          return yield* Cause.done(meta.attempt)
        }
        if (headerMs !== undefined && wait > remaining) {
          if (opts.onStop) {
            yield* opts.onStop({
              reason: "wall",
              class: decision.class,
              message: withReset(decision.message, wait),
              ...(decision.action === undefined ? {} : { action: decision.action }),
              resetAt: now + wait,
              retryAfterMs: headerMs,
            })
          }
          return yield* Cause.done(meta.attempt)
        }
        if (attempt > maxRetries) {
          if (opts.onStop) {
            yield* opts.onStop({
              reason: "cap",
              class: decision.class,
              message: decision.message,
              ...(decision.action === undefined ? {} : { action: decision.action }),
              ...(decision.retryAfterMs === undefined ? {} : { retryAfterMs: decision.retryAfterMs }),
            })
          }
          return yield* Cause.done(meta.attempt)
        }
        budget.spentMs += wait
        yield* opts.set({
          attempt,
          max: maxRetries,
          class: decision.class,
          message: decision.message,
          action: decision.action,
          next: now + wait,
        })
        return [meta.attempt, Duration.millis(wait)] as [number, Duration.Duration]
      })
    }),
  )
}

export function isRetryableTransientError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const err = error as Record<string, unknown>

  // Socket/connection errors — transient
  const code = String(err.code ?? "")
  if (["ECONNRESET", "EPIPE", "ETIMEDOUT", "EAI_AGAIN"].includes(code)) return true
  if (err.name === "AbortError" || err.name === "TimeoutError") return true

  // HTTP status codes — server-side transient
  const status = Number(err.status ?? err.statusCode ?? 0)
  if ([502, 503, 504, 529].includes(status)) return true

  return false
}

export * as SessionRetry from "./retry"
