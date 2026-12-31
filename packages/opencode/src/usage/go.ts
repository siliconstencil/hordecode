export * as GoUsage from "./go"

import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { httpClient } from "@opencode-ai/core/effect/app-node-platform"
import { UsageLimits } from "@opencode-ai/schema/usage-limits"
import { Clock, Context, Duration, Effect, Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { Auth } from "@/auth"

// Hordecode: from opencode 2.2.5 packages/core/src/usage-limits.ts (readGo, meter, the 15 s timeout, 403 as nothing
// to show). Dropped: the Console budgets, the Integration/ConsoleAccess credential lookup (V1 reads the opencode-go key
// from the auth store) and the workspace id header. Added: a 60 s in-process cache so several TUI surfaces share one call.

export const URL = "https://opencode.ai/inference/go/v1/usage"
export const PROVIDER = "opencode-go"
export const CACHE = Duration.seconds(60)
export const TIMEOUT = Duration.seconds(15)

export class UnavailableError extends Schema.TaggedErrorClass<UnavailableError>()("UsageLimits.UnavailableError", {
  message: Schema.String,
}) {}

export interface Interface {
  /** The Go meters for the configured opencode-go API key; null when there is no key. */
  readonly get: () => Effect.Effect<UsageLimits.Go | null, UnavailableError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/GoUsage") {}

const GoMeter = Schema.Struct({
  status: Schema.Literals(["ok", "rate-limited"]),
  percent: Schema.Finite,
  resetsAt: Schema.DateFromString,
})
const GoBody = Schema.Struct({ usage: Schema.Struct({ rolling: GoMeter, weekly: GoMeter, monthly: GoMeter }) })

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const http = yield* HttpClient.HttpClient
    // One entry: the key it was read with (never logged or returned), when, and what came back.
    const cache: { key?: string; at: number; value: UsageLimits.Go | null } = { at: 0, value: null }

    const fetch = (key: string): Effect.Effect<UsageLimits.Go, UnavailableError> =>
      HttpClient.withScope(http)
        .execute(
          HttpClientRequest.get(URL).pipe(HttpClientRequest.acceptJson, HttpClientRequest.bearerToken(key)),
        )
        .pipe(
          // Only the status or the decoding problem is reported; the request, with its Authorization header, is not.
          Effect.mapError(
            (error): UnavailableError =>
              new UnavailableError({ message: `OpenCode Go usage is unavailable: ${reason(error)}` }),
          ),
          Effect.flatMap((response) => {
            if (response.status === 403) {
              return Effect.fail(new UnavailableError({ message: "This key is not a Go subscription key" }))
            }
            return HttpClientResponse.filterStatusOk(response).pipe(
              Effect.flatMap(HttpClientResponse.schemaBodyJson(GoBody)),
              Effect.map((body) => ({
                rolling: meter(body.usage.rolling),
                weekly: meter(body.usage.weekly),
                monthly: meter(body.usage.monthly),
              })),
              Effect.mapError(
                (error): UnavailableError =>
                  new UnavailableError({ message: `OpenCode Go usage is unavailable: ${reason(error)}` }),
              ),
            )
          }),
          Effect.scoped,
          Effect.timeoutOrElse({
            duration: TIMEOUT,
            orElse: () => Effect.fail(new UnavailableError({ message: "OpenCode Go usage timed out" })),
          }),
        )

    const get = Effect.fn("GoUsage.get")(function* () {
      const info = yield* auth
        .get(PROVIDER)
        .pipe(Effect.mapError(() => new UnavailableError({ message: "OpenCode Go credentials could not be read" })))
      if (info?.type !== "api") return null
      const now = yield* Clock.currentTimeMillis
      if (cache.key === info.key && now - cache.at < Duration.toMillis(CACHE)) return cache.value
      const value = yield* fetch(info.key)
      Object.assign(cache, { key: info.key, at: now, value })
      return value
    })

    return Service.of({ get })
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Auth.node, httpClient] })

function meter(value: typeof GoMeter.Type) {
  return { percent: value.percent, limited: value.status === "rate-limited", resetsAt: value.resetsAt.getTime() }
}

function reason(error: unknown) {
  if (typeof error === "object" && error !== null && "_tag" in error && error._tag === "HttpClientError") {
    const response = "response" in error ? (error.response as { status?: number } | undefined) : undefined
    return response?.status ? `HTTP ${response.status}` : "request failed"
  }
  return "unexpected response"
}
