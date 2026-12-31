import { describe, expect, test } from "bun:test"
import { Effect, Layer, Duration } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { Bus } from "@opencode-ai/bus"
import { TuiEvent } from "@opencode-ai/cli/cmd/tui/event"
import { Notice } from "@opencode-ai/core/notice"
import { stuckScanLoop } from "../src/registry"

describe("stuck scan loop", () => {
  test("keeps the 60s cadence after one scan failure", async () => {
    let calls = 0
    const scan = Effect.suspend(() => {
      calls++
      if (calls === 1) return Effect.fail(new Error("db busy"))
      return Effect.void
    })
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* stuckScanLoop(scan, 60_000).pipe(Effect.forkScoped)
        yield* TestClock.adjust(Duration.millis(1))
        yield* Effect.yieldNow
        expect(calls).toBe(1)
        yield* TestClock.adjust(Duration.millis(60_000))
        yield* Effect.yieldNow
        expect(calls).toBe(2)
        yield* TestClock.adjust(Duration.millis(60_000))
        yield* Effect.yieldNow
        expect(calls).toBe(3)
      }).pipe(Effect.provide(TestClock.layer()), Effect.scoped),
    )
  })

  test("emits one warning on failure and one recovery on the next success", async () => {
    const toasts: Array<{ message: string; variant: string }> = []
    const bus = Layer.mock(Bus.Service, {
      publish: (def, properties) =>
        Effect.sync(() => {
          if (def.type === TuiEvent.ToastShow.type) toasts.push(properties as unknown as { message: string; variant: string })
        }),
    })
    const noticeLayer = Notice.layer.pipe(Layer.provide(bus))
    let calls = 0
    const scan = Effect.suspend(() => {
      calls++
      if (calls <= 2) return Effect.fail(new Error("db busy"))
      return Effect.void
    })
    await Effect.runPromise(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        const onFailure = () =>
          notice.note("supervisor.stuck-scan", { enabled: true, message: "Supervisor stuck-scan failed" })
        const onSuccess = () =>
          notice.recovered("supervisor.stuck-scan", { enabled: true, message: "Stuck-scan recovered" })
        yield* stuckScanLoop(scan, 60_000, onFailure, onSuccess).pipe(Effect.forkScoped)
        yield* TestClock.adjust(Duration.minutes(1))
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.seconds(10))
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.minutes(1))
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.minutes(1))
        yield* Effect.yieldNow
        yield* TestClock.adjust(Duration.seconds(10))
        yield* Effect.yieldNow
      }).pipe(Effect.provide(noticeLayer), Effect.provide(TestClock.layer()), Effect.scoped),
    )
    expect(calls).toBeGreaterThanOrEqual(4)
    expect(toasts.map((t) => `${t.variant}:${t.message}`)).toEqual([
      "warning:Supervisor stuck-scan failed",
      "info:Stuck-scan recovered",
    ])
  })
})
