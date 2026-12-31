import { describe, expect } from "bun:test"
import { Effect, Exit, Fiber, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import * as TestClock from "effect/testing/TestClock"
import { Auth } from "../../src/auth"
import { GoUsage } from "../../src/usage/go"
import { testEffect } from "../lib/effect"

// The usage endpoint is documented at https://opencode.ai/docs/go/. No test reaches it: every request goes to a
// mocked HttpClient, and the key below is a placeholder.
const KEY = "test-key-placeholder"
const meter = (percent: number, status = "ok", resetsAt = "2026-12-14T18:00:00.000Z") => ({ status, percent, resetsAt })
const body = {
  usage: {
    rolling: meter(12),
    weekly: meter(45, "ok", "2026-12-20T00:00:00.000Z"),
    monthly: meter(100, "rate-limited", "2027-01-01T00:00:00.000Z"),
  },
}

function setup(input: { key?: string; respond: () => Response | Promise<Response> | "hang" }) {
  const calls: { url: string; authorization: string | undefined }[] = []
  const http = HttpClient.make((request) => {
    calls.push({ url: request.url, authorization: request.headers["authorization"] })
    const answer = input.respond()
    if (answer === "hang") return Effect.never
    return Effect.promise(async () => HttpClientResponse.fromWeb(request, await answer))
  })
  const auth = Layer.mock(Auth.Service)({
    get: (providerID) =>
      Effect.succeed(
        providerID === "opencode-go" && input.key ? { type: "api" as const, key: input.key } : undefined,
      ),
  })
  const layer = GoUsage.layer.pipe(Layer.provide(Layer.mergeAll(auth, Layer.succeed(HttpClient.HttpClient, http))))
  return { calls, layer }
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } })

const run = <A, E>(
  s: ReturnType<typeof setup>,
  effect: (service: GoUsage.Interface) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const service = yield* GoUsage.Service
    return yield* effect(service)
  }).pipe(Effect.provide(s.layer))

const it = testEffect(Layer.empty)

describe("GoUsage", () => {
  it.effect("returns null without calling the endpoint when no opencode-go key is configured", () => {
    const s = setup({ respond: () => json(body) })
    return run(s, (service) => service.get()).pipe(
      Effect.map((value) => {
        expect(value).toBeNull()
        expect(s.calls).toHaveLength(0)
      }),
    )
  })

  it.effect("parses the three meters: ISO to epoch ms, rate-limited to limited", () => {
    const s = setup({ key: KEY, respond: () => json(body) })
    return run(s, (service) => service.get()).pipe(
      Effect.map((value) => {
        expect(value).toEqual({
          rolling: { percent: 12, limited: false, resetsAt: Date.parse("2026-12-14T18:00:00.000Z") },
          weekly: { percent: 45, limited: false, resetsAt: Date.parse("2026-12-20T00:00:00.000Z") },
          monthly: { percent: 100, limited: true, resetsAt: Date.parse("2027-01-01T00:00:00.000Z") },
        })
        expect(s.calls).toEqual([
          { url: "https://opencode.ai/inference/go/v1/usage", authorization: `Bearer ${KEY}` },
        ])
      }),
    )
  })

  it.effect("distinguishes a 403 key from a missing key", () => {
    const s = setup({ key: KEY, respond: () => json({ error: "forbidden" }, 403) })
    return Effect.gen(function* () {
      const missing = yield* run(setup({ respond: () => json(body) }), (service) => service.get())
      expect(missing).toBeNull()
      const exit = yield* run(s, (service) => service.get().pipe(Effect.exit))
      expect(Exit.isFailure(exit)).toBe(true)
      expect(JSON.stringify(exit)).toContain("This key is not a Go subscription key")
      expect(JSON.stringify(exit)).not.toContain("No OpenCode Go API key")
    })
  })

  for (const status of [401, 500]) {
    it.effect(`surfaces ${status} as unavailable without leaking the key`, () => {
      const s = setup({ key: KEY, respond: () => json({ error: "nope" }, status) })
      return run(s, (service) => service.get().pipe(Effect.exit)).pipe(
        Effect.map((exit) => {
          expect(Exit.isFailure(exit)).toBe(true)
          const text = JSON.stringify(exit)
          expect(text).toContain("UsageLimits.UnavailableError")
          expect(text).not.toContain(KEY)
        }),
      )
    })
  }

  it.effect("surfaces a malformed body as unavailable", () => {
    const s = setup({ key: KEY, respond: () => json({ usage: {} }) })
    return run(s, (service) => service.get().pipe(Effect.exit)).pipe(
      Effect.map((exit) => expect(Exit.isFailure(exit)).toBe(true)),
    )
  })

  it.effect("surfaces a request that never answers as unavailable after 15 seconds", () => {
    const s = setup({ key: KEY, respond: () => "hang" })
    return run(s, (service) =>
      Effect.gen(function* () {
        const fiber = yield* service.get().pipe(Effect.exit, Effect.forkScoped)
        yield* TestClock.adjust("14 seconds")
        expect(fiber.pollUnsafe()).toBeUndefined()
        yield* TestClock.adjust("2 seconds")
        const exit = yield* Fiber.join(fiber)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(JSON.stringify(exit)).toContain("timed out")
      }).pipe(Effect.scoped),
    )
  })

  it.effect("serves two calls inside the cache window with one request, and a third after it", () => {
    const s = setup({ key: KEY, respond: () => json(body) })
    return run(s, (service) =>
      Effect.gen(function* () {
        yield* service.get()
        yield* TestClock.adjust("30 seconds")
        yield* service.get()
        expect(s.calls).toHaveLength(1)
        yield* TestClock.adjust("31 seconds")
        yield* service.get()
        expect(s.calls).toHaveLength(2)
      }),
    )
  })

  it.effect("does not cache a failure", () => {
    let fail = true
    const s = setup({ key: KEY, respond: () => (fail ? json({}, 500) : json(body)) })
    return run(s, (service) =>
      Effect.gen(function* () {
        expect(Exit.isFailure(yield* service.get().pipe(Effect.exit))).toBe(true)
        fail = false
        expect(yield* service.get()).not.toBeNull()
        expect(s.calls).toHaveLength(2)
      }),
    )
  })

  it.effect("fetches again when the key changes", () => {
    let key = KEY
    const calls: string[] = []
    const http = HttpClient.make((request) => {
      calls.push(request.headers["authorization"] ?? "")
      return Effect.promise(async () => HttpClientResponse.fromWeb(request, json(body)))
    })
    const auth = Layer.mock(Auth.Service)({
      get: () => Effect.sync(() => ({ type: "api" as const, key })),
    })
    const layer = GoUsage.layer.pipe(Layer.provide(Layer.mergeAll(auth, Layer.succeed(HttpClient.HttpClient, http))))
    return Effect.gen(function* () {
      const service = yield* GoUsage.Service
      yield* service.get()
      key = "other-placeholder"
      yield* service.get()
      expect(calls).toEqual([`Bearer ${KEY}`, "Bearer other-placeholder"])
    }).pipe(Effect.provide(layer))
  })
})
