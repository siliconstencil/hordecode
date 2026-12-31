import { expect, test } from "bun:test"
import { Deferred, Effect, Fiber } from "effect"
import { waitWithAbort } from "@/tool/workflow"

test("an aborted workflow wait cancels the run and returns its cancelled outcome", async () => {
  const outcome = await Effect.runPromise(
    Effect.scoped(Effect.gen(function* () {
      const deferred = yield* Deferred.make<string>()
      const controller = new AbortController()
      let cancelled = false
      const fiber = yield* Effect.forkScoped(
        waitWithAbort({
          wait: Deferred.await(deferred),
          cancel: Effect.gen(function* () {
            cancelled = true
            yield* Deferred.succeed(deferred, "cancelled")
          }),
          signal: controller.signal,
        }),
      )
      yield* Effect.sleep("1 millis")
      controller.abort()
      const result = yield* Fiber.join(fiber)
      return { result, cancelled }
    })),
  )
  expect(outcome.cancelled).toBe(true)
  expect(outcome.result).toBe("cancelled")
})
