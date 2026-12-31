import { afterEach, beforeEach, describe, expect } from "bun:test"
import { Cause, Clock, Effect, Exit, Layer } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import * as TestClock from "effect/testing/TestClock"
import { Agent } from "../../src/agent/agent"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { MessageID, SessionID } from "../../src/session/schema"
import { Truncate } from "../../src/tool/truncate"
import { selectWebSearchProvider, WebSearchTool, webSearchProviderLabel } from "../../src/tool/websearch"
import type { WebSearchProvider } from "../../src/tool/websearch"
import { testEffect } from "../lib/effect"
import { Tool } from "@/tool/tool"

const it = testEffect(Layer.empty)

const savedEnv = {
  hordecode: process.env.HORDECODE_WEBSEARCH_PROVIDER,
  opencode: process.env.OPENCODE_WEBSEARCH_PROVIDER,
}

beforeEach(() => {
  delete process.env.HORDECODE_WEBSEARCH_PROVIDER
  delete process.env.OPENCODE_WEBSEARCH_PROVIDER
})

afterEach(() => {
  if (savedEnv.hordecode === undefined) delete process.env.HORDECODE_WEBSEARCH_PROVIDER
  else process.env.HORDECODE_WEBSEARCH_PROVIDER = savedEnv.hordecode
  if (savedEnv.opencode === undefined) delete process.env.OPENCODE_WEBSEARCH_PROVIDER
  else process.env.OPENCODE_WEBSEARCH_PROVIDER = savedEnv.opencode
})

const success = () =>
  new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "ok" }] },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  )

const rateLimited = (retryAfter?: string) =>
  new Response("rate limited", {
    status: 429,
    headers: {
      "content-type": "text/plain",
      ...(retryAfter === undefined ? {} : { "retry-after": retryAfter }),
    },
  })

const serverUnavailable = () =>
  new Response("unavailable", { status: 503, headers: { "content-type": "text/plain" } })

const jsonRpcError = () =>
  new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32000, message: "Rate limit exceeded" },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  )

const providerOf = (url: string): WebSearchProvider => (url.includes("mcp.exa.ai") ? "exa" : "parallel")

function harness(respond: (provider: WebSearchProvider, call: number) => Response) {
  const calls: WebSearchProvider[] = []
  const counts = new Map<WebSearchProvider, number>()
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const provider = providerOf(request.url)
      calls.push(provider)
      const call = (counts.get(provider) ?? 0) + 1
      counts.set(provider, call)
      return HttpClientResponse.fromWeb(request, respond(provider, call))
    }),
  )
  const layer = Layer.mergeAll(
    Layer.succeed(HttpClient.HttpClient, http),
    RuntimeFlags.layer({ enableExa: false, enableParallel: false }),
    Layer.mock(Agent.Service, {
      get: () => Effect.succeed({ name: "build" } as unknown as Agent.Info),
    }),
    Layer.mock(Truncate.Service, {
      output: (text: string) => Effect.succeed({ content: text, truncated: false } as const),
    }),
  )
  return { calls, layer }
}

const ctx = (sessionID: string): Tool.Context => ({
  sessionID: SessionID.make(sessionID),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
})

const failureText = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? String(Cause.squash(exit.cause)) : ""

describe("tool.websearch cooldown", () => {
  it.effect("cools a rate-limited provider and falls back until the cooldown expires", () => {
    const sessionID = "ses_cooldown_a"
    const primary = selectWebSearchProvider(sessionID)
    const alternate: WebSearchProvider = primary === "exa" ? "parallel" : "exa"
    const h = harness((provider, call) => (provider === primary && call === 1 ? rateLimited("60") : success()))
    return Effect.gen(function* () {
      const info = yield* WebSearchTool
      const tool = yield* info.init()
      const runCtx = ctx(sessionID)

      const first = yield* tool.execute({ query: "first" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(first)).toBe(true)
      const text = failureText(first)
      expect(text).toContain(webSearchProviderLabel(primary))
      expect(text).toContain("60s")
      expect(h.calls).toEqual([primary])

      const second = yield* tool.execute({ query: "second" }, runCtx)
      expect(second.output).toBe("ok")
      expect(h.calls).toEqual([primary, alternate])

      yield* TestClock.adjust("60 seconds")
      const third = yield* tool.execute({ query: "third" }, runCtx)
      expect(third.output).toBe("ok")
      expect(h.calls).toEqual([primary, alternate, primary])
    }).pipe(Effect.provide(h.layer))
  })

  it.effect("cools a provider after a 5xx and reports the provider and wait", () => {
    const sessionID = "ses_cooldown_b"
    const primary = selectWebSearchProvider(sessionID)
    const alternate: WebSearchProvider = primary === "exa" ? "parallel" : "exa"
    const h = harness((provider, call) =>
      provider === primary && call === 1 ? serverUnavailable() : success(),
    )
    return Effect.gen(function* () {
      const info = yield* WebSearchTool
      const tool = yield* info.init()
      const runCtx = ctx(sessionID)

      const first = yield* tool.execute({ query: "first" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(first)).toBe(true)
      const text = failureText(first)
      expect(text).toContain(webSearchProviderLabel(primary))
      expect(text).toContain("503")
      expect(text).toContain("60s")

      const second = yield* tool.execute({ query: "second" }, runCtx)
      expect(second.output).toBe("ok")
      expect(h.calls).toEqual([primary, alternate])
    }).pipe(Effect.provide(h.layer))
  })

  it.effect("cools a provider after a JSON-RPC server error", () => {
    const sessionID = "ses_cooldown_c"
    const primary = selectWebSearchProvider(sessionID)
    const alternate: WebSearchProvider = primary === "exa" ? "parallel" : "exa"
    const h = harness((provider, call) => (provider === primary && call === 1 ? jsonRpcError() : success()))
    return Effect.gen(function* () {
      const info = yield* WebSearchTool
      const tool = yield* info.init()
      const runCtx = ctx(sessionID)

      const first = yield* tool.execute({ query: "first" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(first)).toBe(true)
      const text = failureText(first)
      expect(text).toContain(webSearchProviderLabel(primary))
      expect(text).toContain("server error")
      expect(text).toContain("60s")

      const second = yield* tool.execute({ query: "second" }, runCtx)
      expect(second.output).toBe("ok")
      expect(h.calls).toEqual([primary, alternate])
    }).pipe(Effect.provide(h.layer))
  })

  it.effect("returns the earliest cooldown error without calling when both providers are cooling", () => {
    const sessionID = "ses_cooldown_d"
    const primary = selectWebSearchProvider(sessionID)
    const alternate: WebSearchProvider = primary === "exa" ? "parallel" : "exa"
    const h = harness((provider, call) => {
      if (provider === primary && call === 1) return rateLimited("30")
      if (provider === alternate && call === 1) return rateLimited("60")
      return success()
    })
    return Effect.gen(function* () {
      const info = yield* WebSearchTool
      const tool = yield* info.init()
      const runCtx = ctx(sessionID)

      const first = yield* tool.execute({ query: "first" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(first)).toBe(true)
      const second = yield* tool.execute({ query: "second" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(second)).toBe(true)
      expect(h.calls).toEqual([primary, alternate])

      const third = yield* tool.execute({ query: "third" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(third)).toBe(true)
      const text = failureText(third)
      expect(text).toContain(webSearchProviderLabel(primary))
      expect(text).toContain("30s")
      expect(text).toContain("429")
      expect(h.calls).toEqual([primary, alternate])

      yield* TestClock.adjust("30 seconds")
      const fourth = yield* tool.execute({ query: "fourth" }, runCtx)
      expect(fourth.output).toBe("ok")
      expect(h.calls).toEqual([primary, alternate, primary])
    }).pipe(Effect.provide(h.layer))
  })

  it.effect("parses an HTTP date Retry-After header", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const sessionID = "ses_cooldown_e"
      const primary = selectWebSearchProvider(sessionID)
      const h = harness((provider, call) =>
        provider === primary && call === 1 ? rateLimited(new Date(now + 30_000).toUTCString()) : success(),
      )
      return yield* Effect.gen(function* () {
        const info = yield* WebSearchTool
        const tool = yield* info.init()
        const first = yield* tool.execute({ query: "first" }, ctx(sessionID)).pipe(Effect.exit)
        expect(Exit.isFailure(first)).toBe(true)
        expect(failureText(first)).toContain("30s")
      }).pipe(Effect.provide(h.layer))
    }),
  )

  it.effect("enforces cooldown for an explicit provider override", () => {
    const sessionID = "ses_cooldown_f"
    const h = harness((provider, call) => (call === 1 ? rateLimited("60") : success()))
    return Effect.gen(function* () {
      process.env.HORDECODE_WEBSEARCH_PROVIDER = "exa"
      const info = yield* WebSearchTool
      const tool = yield* info.init()
      const runCtx = ctx(sessionID)

      const first = yield* tool.execute({ query: "first" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(first)).toBe(true)
      expect(failureText(first)).toContain("Exa Web Search")

      const second = yield* tool.execute({ query: "second" }, runCtx).pipe(Effect.exit)
      expect(Exit.isFailure(second)).toBe(true)
      expect(failureText(second)).toContain("60s")
      expect(h.calls).toEqual(["exa"])
    }).pipe(Effect.provide(h.layer))
  })
})
