import { GoUsage } from "@/usage/go"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { UpstreamError } from "../errors"

export const usageHandlers = HttpApiBuilder.group(InstanceHttpApi, "usage", (handlers) =>
  Effect.gen(function* () {
    const usage = yield* GoUsage.Service

    const go = Effect.fn("UsageHttpApi.go")(function* () {
      return yield* usage
        .get()
        .pipe(Effect.mapError((error) => new UpstreamError({ message: error.message, service: "opencode-go" })))
    })

    return handlers.handle("go", go)
  }),
)
