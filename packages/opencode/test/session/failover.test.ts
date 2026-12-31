import { describe, expect, test } from "bun:test"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Clock, Effect, Schedule, Schema } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { SessionRetry } from "../../src/session/retry"

const provider = "test"

function apiError(input: {
  message?: string
  statusCode?: number
  isRetryable?: boolean
  responseHeaders?: Record<string, string>
  responseBody?: string
}): SessionV1.APIError {
  const message = input.message ?? "boom"
  return Schema.decodeUnknownSync(SessionV1.APIError.Schema)(
    new SessionV1.APIError({
      message,
      statusCode: input.statusCode,
      isRetryable: input.isRetryable ?? true,
      responseHeaders: input.responseHeaders,
      responseBody: input.responseBody,
    }).toObject() as never,
  )
}

const retryAfter = (headers: Record<string, string>, statusCode = 429, responseBody?: string) =>
  apiError({ statusCode, responseHeaders: headers, responseBody })

const freeError = () =>
  apiError({
    message: "Free usage exceeded",
    statusCode: 429,
    responseBody: JSON.stringify({
      type: "error",
      error: { type: "FreeUsageLimitError", message: "Free usage exceeded" },
    }),
  })

const goError = (headers?: Record<string, string>) =>
  apiError({
    message: "Subscription quota exceeded. You can continue using free models.",
    statusCode: 429,
    ...(headers ? { responseHeaders: headers } : {}),
    responseBody: JSON.stringify({
      type: "error",
      error: {
        type: "GoUsageLimitError",
        message: "Subscription quota exceeded. You can continue using free models.",
      },
      metadata: { workspace: "wrk_test", limitName: "5 hour" },
    }),
  })

describe("failover.classify", () => {
  test("classifies retryable errors into transient and capacity", () => {
    expect(SessionRetry.classify(retryAfter({}, 429), provider)).toMatchObject({
      kind: "retry",
      class: "transient",
    })
    expect(
      SessionRetry.classify(apiError({ statusCode: 500, message: "Internal server error" }), provider),
    ).toMatchObject({ kind: "retry", class: "transient" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 502, message: "Bad gateway", isRetryable: false }), provider),
    ).toMatchObject({ kind: "retry", class: "transient" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 503, message: "Service unavailable", isRetryable: false }), provider),
    ).toMatchObject({ kind: "retry", class: "capacity" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 529, message: "Overloaded", isRetryable: false }), provider),
    ).toMatchObject({ kind: "retry", class: "capacity" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 429, message: "The inference service is overloaded" }), provider),
    ).toMatchObject({ kind: "retry", class: "capacity" })
  })

  test("classifies permanent 4xx errors as stop/permanent", () => {
    expect(
      SessionRetry.classify(apiError({ statusCode: 400, message: "Bad request", isRetryable: false }), provider),
    ).toMatchObject({ kind: "stop", class: "permanent" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 401, message: "Unauthorized", isRetryable: false }), provider),
    ).toMatchObject({ kind: "stop", class: "permanent" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 403, message: "Forbidden", isRetryable: false }), provider),
    ).toMatchObject({ kind: "stop", class: "permanent" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 404, message: "Not found", isRetryable: false }), provider),
    ).toMatchObject({ kind: "stop", class: "permanent" })
    expect(
      SessionRetry.classify(apiError({ statusCode: 413, message: "Payload too large", isRetryable: false }), provider),
    ).toMatchObject({ kind: "stop", class: "permanent" })
  })

  test("classifies quota errors as stop/quota with reset time", () => {
    const quota = SessionRetry.classify(
      retryAfter({ "retry-after": "900" }, 402, JSON.stringify({ error: { code: "insufficient_quota" } })),
      provider,
      1000,
    )
    expect(quota).toMatchObject({ kind: "stop", class: "quota", retryAfterMs: 900_000, resetAt: 901_000 })
    expect(quota.message).toContain("It will reset in 15 minutes")
    expect(
      SessionRetry.classify(
        apiError({
          statusCode: 429,
          message: "Quota exceeded",
          responseBody: '{"error":{"code":"insufficient_quota"}}',
        }),
        provider,
      ),
    ).toMatchObject({ kind: "stop", class: "quota" })
  })

  test("Free limit stops, keeps upsell action, and never uses an empty interval", () => {
    const result = SessionRetry.classify(freeError(), "opencode")
    expect(result).toMatchObject({ kind: "stop", class: "quota" })
    expect(result.action?.reason).toBe("free_tier_limit")
    expect(result.action?.link).toBe(SessionRetry.GO_UPSELL_URL)
    expect(result.message).toMatch(/reset time is unknown/i)
    expect(SessionRetry.retryable(freeError(), "opencode")).toBeUndefined()
  })

  test("Go limit stops with reset text from retry-after and unknown when missing", () => {
    const withHeader = SessionRetry.classify(goError({ "retry-after": "900" }), "opencode-go")
    expect(withHeader).toMatchObject({ kind: "stop", class: "quota", retryAfterMs: 900_000 })
    expect(withHeader.action?.reason).toBe("account_rate_limit")
    expect(withHeader.message).toContain("It will reset in 15 minutes")

    const without = SessionRetry.classify(goError(), "opencode-go")
    expect(without).toMatchObject({ kind: "stop", class: "quota" })
    expect(without.action?.reason).toBe("account_rate_limit")
    expect(without.message).toMatch(/reset time is unknown/i)
    expect(without.message).not.toContain("in .")
    expect(SessionRetry.retryable(goError(), "opencode-go")).toBeUndefined()
  })
})

describe("failover.retry-after", () => {
  test("parses seconds, retry-after-ms, and HTTP dates against an explicit clock", () => {
    const now = 1_700_000_000_000
    expect(SessionRetry.retryAfterMs(retryAfter({ "retry-after": "7" }), now)).toBe(7000)
    expect(SessionRetry.retryAfterMs(retryAfter({ "retry-after-ms": "6093" }), now)).toBe(6093)
    expect(
      SessionRetry.retryAfterMs(retryAfter({ "retry-after": new Date(now + 20_000).toUTCString() }), now),
    ).toBe(20_000)
  })

  test("ignores invalid, negative, and past headers and falls back to the capped exponential", () => {
    const invalid = retryAfter({ "retry-after": "not-a-number" })
    expect(SessionRetry.retryAfterMs(invalid, 0)).toBeUndefined()
    expect(SessionRetry.delay(1, invalid, 0, 0)).toBe(2000)
    expect(SessionRetry.retryAfterMs(retryAfter({ "retry-after": "-5" }), 0)).toBeUndefined()
    expect(SessionRetry.retryAfterMs(retryAfter({ "retry-after": new Date(-1000).toUTCString() }), 0)).toBeUndefined()
    expect(SessionRetry.delay(1, retryAfter({ "retry-after-ms": "999999999999" }), 0, 0)).toBe(
      SessionRetry.RETRY_INLINE_MAX,
    )
    expect(SessionRetry.delay(1, retryAfter({ "retry-after": "61" }), 0, 0)).toBe(60_000)
  })

  test("no-header exponential ladder stays under 30 seconds plus jitter", () => {
    expect(SessionRetry.delay(1, apiError({}), 0)).toBe(2000)
    expect(SessionRetry.delay(2, apiError({}), 0)).toBe(4000)
    expect(SessionRetry.delay(3, apiError({}), 0)).toBe(8000)
    expect(SessionRetry.delay(4, apiError({}), 0)).toBe(16_000)
    expect(SessionRetry.delay(5, apiError({}), 0)).toBe(30_000)
    expect(SessionRetry.delay(8, apiError({}), 1)).toBe(30_000)
  })
})

type Scheduled = {
  attempt: number
  max?: number
  message: string
  next: number
  class?: string
}

type Stopped = {
  reason: string
  class: string
  message: string
  resetAt?: number
  action?: SessionRetry.Retryable["action"]
}

function drive(
  error: SessionRetry.Err,
  steps: number,
  opts?: {
    headless?: boolean
    canRetry?: () => boolean
    budget?: SessionRetry.TurnBudget
    random?: () => number
  },
) {
  const scheduled: Scheduled[] = []
  const stops: Stopped[] = []
  return Effect.runPromise(
    Effect.gen(function* () {
      const policy = SessionRetry.policy({
        provider,
        parse: () => error,
        set: (info) =>
          Effect.sync(() =>
            void scheduled.push({
              attempt: info.attempt,
              max: info.max,
              message: info.message,
              next: info.next,
              class: info.class,
            }),
          ),
        onStop: (info) => Effect.sync(() => void stops.push(info as Stopped)),
        headless: opts?.headless,
        canRetry: opts?.canRetry,
        budget: opts?.budget,
        random: opts?.random ?? (() => 0),
      })
      const step = yield* Schedule.toStep(policy)
      for (let index = 0; index < steps; index++) {
        const now = yield* Clock.currentTimeMillis
        const result = yield* Effect.exit(step(now, error))
        if (result._tag === "Success") yield* TestClock.adjust(result.value[1])
      }
      return { scheduled, stops }
    }).pipe(Effect.provide(TestClock.layer())),
  )
}

describe("failover.policy", () => {
  test("transient retries cap at 8 and capacity at 3 attempts", async () => {
    const transient = await drive(retryAfter({ "retry-after-ms": "0" }), 12)
    expect(transient.scheduled.map((s) => s.attempt)).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8])
    expect(transient.scheduled[0]).toMatchObject({ max: 8, class: "transient" })
    expect(transient.stops.at(-1)).toMatchObject({ reason: "cap", class: "transient" })

    const capacity = await drive(retryAfter({ "retry-after-ms": "0" }, 503), 8)
    expect(capacity.scheduled.map((s) => s.attempt)).toStrictEqual([1, 2])
    expect(capacity.scheduled[0]).toMatchObject({ max: 2, class: "capacity" })
    expect(capacity.stops.at(-1)).toMatchObject({ reason: "cap", class: "capacity" })

    const overloaded = await drive(retryAfter({ "retry-after-ms": "0" }, 529), 8)
    expect(overloaded.scheduled.map((s) => s.attempt)).toStrictEqual([1, 2])
  })

  test("quota stops without sleeping or scheduling", async () => {
    const quota = await drive(retryAfter({ "retry-after": "900" }, 402), 4)
    expect(quota.scheduled).toStrictEqual([])
    expect(quota.stops.at(-1)).toMatchObject({ reason: "quota", class: "quota" })

    const free = await drive(freeError(), 4)
    expect(free.scheduled).toStrictEqual([])
    expect(free.stops.at(-1)?.reason).toBe("quota")

    const go = await drive(goError({ "retry-after": "900" }), 4)
    expect(go.scheduled).toStrictEqual([])
    expect(go.stops.at(-1)?.reason).toBe("quota")
    expect(go.stops.at(-1)?.action?.reason).toBe("account_rate_limit")
  })

  test("Retry-After <= 60s waits inline", async () => {
    const short = await drive(retryAfter({ "retry-after": "7" }), 1, { budget: { spentMs: 0 } })
    expect(short.scheduled[0]).toMatchObject({ attempt: 1, next: 7000 })
    const sixty = await drive(retryAfter({ "retry-after": "60" }), 1, { budget: { spentMs: 0 } })
    expect(sixty.scheduled[0]).toMatchObject({ attempt: 1, next: 60_000 })
  })

  test("Retry-After above 60s waits with countdown when interactive and stops when headless", async () => {
    const interactive = await drive(retryAfter({ "retry-after": "61" }), 1, { budget: { spentMs: 0 } })
    expect(interactive.scheduled[0]).toMatchObject({ attempt: 1, next: 61_000 })

    const headless = await drive(retryAfter({ "retry-after": "61" }), 1, { headless: true })
    expect(headless.scheduled).toStrictEqual([])
    expect(headless.stops.at(-1)).toMatchObject({ reason: "headless" })
    expect(headless.stops.at(-1)?.resetAt).toBe(61_000)
  })

  test("Retry-After beyond the remaining wall stops with the reset time", async () => {
    const result = await drive(retryAfter({ "retry-after": "400" }), 1, { budget: { spentMs: 0 } })
    expect(result.scheduled).toStrictEqual([])
    expect(result.stops.at(-1)).toMatchObject({ reason: "wall", resetAt: 400_000 })
    expect(result.stops.at(-1)?.message).toMatch(/reset/i)
  })

  test("turn wall caps sleeping at 5 minutes and a new budget starts fresh", async () => {
    const budget = { spentMs: 0 }
    const first = await drive(retryAfter({ "retry-after": "60" }), 10, { budget })
    expect(first.scheduled.map((s) => s.attempt)).toStrictEqual([1, 2, 3, 4, 5])
    expect(budget.spentMs).toBe(300_000)
    expect(first.stops.at(-1)).toMatchObject({ reason: "wall" })

    const next = await drive(retryAfter({ "retry-after": "60" }), 1, { budget: { spentMs: 0 } })
    expect(next.scheduled.map((s) => s.attempt)).toStrictEqual([1])
  })

  test("worst-case no-header transient turn sleeps 150s (8 retries), not 75 min", async () => {
    expect(SessionRetry.RETRY_TRANSIENT_MAX_RETRIES).toBe(8)
    expect(SessionRetry.RETRY_CAPACITY_MAX_ATTEMPTS).toBe(3)
    expect(SessionRetry.RETRY_TURN_WALL_MS).toBe(300_000)
    expect(SessionRetry.RETRY_INLINE_MAX).toBe(60_000)

    const budget = { spentMs: 0 }
    const result = await drive(apiError({ statusCode: 429, message: "Too Many Requests" }), 9, { budget })
    expect(result.scheduled.map((s) => s.attempt)).toStrictEqual([1, 2, 3, 4, 5, 6, 7, 8])
    const waits = result.scheduled.map((s, index) => s.next - (index === 0 ? 0 : result.scheduled[index - 1]!.next))
    expect(waits).toStrictEqual([2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000, 30_000])
    expect(budget.spentMs).toBe(150_000)
  })

  test("does not schedule a retry when the step already produced output or ran a tool", async () => {
    const result = await drive(retryAfter({ "retry-after-ms": "0" }), 1, { canRetry: () => false })
    expect(result.scheduled).toStrictEqual([])
    expect(result.stops.at(-1)).toMatchObject({ reason: "no_replay" })
  })
})
