import { NodeHttpServer } from "@effect/platform-node"
import { describe, expect } from "bun:test"
import { Effect, Layer, Option, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpRouter } from "effect/unstable/http"
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi"
import { ServerAuth } from "../../src/server/auth"
import {
  StrictAuthorization,
  strictAuthorizationLayer,
} from "../../src/server/routes/instance/httpapi/middleware/authorization"
import { testEffect } from "../lib/effect"

// AT-9: /sync/replay and /sync/steal mutate session ownership across
// directories. Unlike the ordinary Authorization middleware they must not pass
// through when no server password is configured; strict auth denies by default.
const Api = HttpApi.make("test-strict-authorization").add(
  HttpApiGroup.make("test")
    .add(HttpApiEndpoint.post("probe", "/probe", { success: Schema.Boolean }))
    .middleware(StrictAuthorization),
)

const handlers = HttpApiBuilder.group(Api, "test", (handlers) =>
  handlers.handle("probe", () => Effect.succeed(true)),
)

const apiLayer = HttpRouter.serve(
  HttpApiBuilder.layer(Api).pipe(Layer.provide(handlers), Layer.provide(strictAuthorizationLayer)),
  { disableListenLog: true, disableLogger: true },
).pipe(Layer.provideMerge(NodeHttpServer.layerTest))

const noAuthLayer = ServerAuth.Config.configLayer({ password: Option.none(), username: "opencode" })
const secretLayer = ServerAuth.Config.configLayer({ password: Option.some("secret"), username: "opencode" })

const it = testEffect(apiLayer.pipe(Layer.provide(noAuthLayer)))
const itSecret = testEffect(apiLayer.pipe(Layer.provide(secretLayer)))

const basic = (username: string, password: string) => ServerAuth.header({ username, password }) ?? ""

const probe = (headers?: Record<string, string>) =>
  HttpClientRequest.post("/probe").pipe(
    headers ? HttpClientRequest.setHeaders(headers) : (request) => request,
    HttpClient.execute,
  )

describe("strict authorization middleware (sync closure)", () => {
  it.live("rejects when no server password is configured", () =>
    Effect.gen(function* () {
      const response = yield* probe()
      expect(response.status).toBe(401)
    }),
  )

  itSecret.live("rejects a request with no credential", () =>
    Effect.gen(function* () {
      const response = yield* probe()
      expect(response.status).toBe(401)
    }),
  )

  itSecret.live("rejects a wrong password", () =>
    Effect.gen(function* () {
      const response = yield* probe({ authorization: basic("opencode", "wrong") })
      expect(response.status).toBe(401)
    }),
  )

  itSecret.live("accepts the configured credential", () =>
    Effect.gen(function* () {
      const response = yield* probe({ authorization: basic("opencode", "secret") })
      expect(response.status).toBe(200)
      expect(yield* response.json).toBe(true)
    }),
  )
})
