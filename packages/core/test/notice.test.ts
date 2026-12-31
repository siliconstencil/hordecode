import { describe, expect, test } from "bun:test"
import { Duration, Effect, Layer } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { Bus } from "@opencode-ai/bus"
import { TuiEvent } from "@opencode-ai/cli/cmd/tui/event"
import { Notice } from "../src/notice"

const settle = Effect.gen(function* () {
  for (let i = 0; i < 10; i++) yield* Effect.yieldNow
})

type Toast = { message: string; variant: string; title?: string; duration?: number; sessionID?: string }

function harness() {
  const toasts: Toast[] = []
  const bus = Layer.mock(Bus.Service, {
    publish: (def, properties) =>
      Effect.sync(() => {
        if (def.type === TuiEvent.ToastShow.type) toasts.push(properties as unknown as Toast)
      }),
  })
  const layer = Notice.layer.pipe(Layer.provide(bus))
  const run = <A, E>(effect: Effect.Effect<A, E, Notice.Service>) =>
    Effect.runPromise(
      Effect.scoped(
        effect.pipe(Effect.provide(layer), Effect.provide(TestClock.layer())),
      ),
    )
  return { toasts, run }
}

describe("notice helper", () => {
  test("settle helper terminates with bounded work and memory", async () => {
    const before = process.memoryUsage().heapUsed
    const started = performance.now()
    await Effect.runPromise(settle)
    expect(performance.now() - started).toBeLessThan(1000)
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(64 * 1024 * 1024)
  })

  test("disabled publishes nothing and leaves no active state", async () => {
    const h = harness()
    await h.run(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* notice.note("peer:poll", { enabled: false, message: "Peer poll failed" })
        yield* notice.recovered("peer:poll", { enabled: false, message: "Peer poll recovered" })
        yield* notice.recovered("peer:poll", { enabled: true, message: "Peer poll recovered" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
      }),
    )
    expect(h.toasts).toEqual([])
  })

  test("first failure publishes one warning toast without a session", async () => {
    const h = harness()
    await h.run(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* notice.note("peer:poll", { enabled: true, message: "Peer poll failed" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
      }),
    )
    expect(h.toasts.length).toBe(1)
    expect(h.toasts[0].message).toBe("Peer poll failed")
    expect(h.toasts[0].variant).toBe("warning")
    expect(h.toasts[0].duration).toBe(8000)
    expect(h.toasts[0].sessionID).toBeUndefined()
  })

  test("repeated note for the same key is dropped", async () => {
    const h = harness()
    await h.run(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* notice.note("peer:poll", { enabled: true, message: "Peer poll failed" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
        yield* notice.note("peer:poll", { enabled: true, message: "Peer poll failed" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
      }),
    )
    expect(h.toasts.length).toBe(1)
  })

  test("recovered is silent when inactive and publishes info then clears when active", async () => {
    const h = harness()
    await h.run(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* notice.recovered("peer:poll", { enabled: true, message: "Peer poll recovered" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
        yield* notice.note("peer:poll", { enabled: true, message: "Peer poll failed" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
        yield* notice.recovered("peer:poll", { enabled: true, message: "Peer poll recovered" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
        yield* notice.recovered("peer:poll", { enabled: true, message: "Peer poll recovered" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
        yield* notice.note("peer:poll", { enabled: true, message: "Peer poll failed" })
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
      }),
    )
    expect(h.toasts.map((t) => `${t.variant}:${t.message}`)).toEqual([
      "warning:Peer poll failed",
      "info:Peer poll recovered",
      "warning:Peer poll failed",
    ])
    expect(h.toasts[1].duration).toBe(5000)
  })

  test("burst inside one window coalesces into a single toast", async () => {
    const h = harness()
    await h.run(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* notice.note("mcp:a", { enabled: true, message: "MCP server a unavailable" })
        yield* notice.note("mcp:b", { enabled: true, message: "MCP server b unavailable" })
        yield* notice.note("db.upkeep", { enabled: true, message: "Database upkeep cycle failed" })
        yield* settle
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
      }),
    )
    expect(h.toasts.length).toBe(1)
    expect(h.toasts[0].message).toBe(
      "MCP server a unavailable; MCP server b unavailable; Database upkeep cycle failed",
    )
    expect(h.toasts[0].variant).toBe("warning")
  })

  test("long burst caps the message at four lines and reports the remainder", async () => {
    const h = harness()
    await h.run(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        for (const key of ["a", "b", "c", "d", "e", "f"]) {
          yield* notice.note(key, { enabled: true, message: `line ${key}` })
        }
        yield* settle
        yield* TestClock.adjust(Duration.seconds(10))
        yield* settle
      }),
    )
    expect(h.toasts.length).toBe(1)
    expect(h.toasts[0].message).toBe("line a; line b; line c; line d; +2 more")
    // Hordecode: the event carries every line for the TUI notice history.
    expect((h.toasts[0] as { details?: string[] }).details).toEqual(["line a", "line b", "line c", "line d", "line e", "line f"])
  })

  test("a toast queued inside the minimum gap waits for the gap", async () => {
    const h = harness()
    await h.run(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* notice.note("mcp:a", { enabled: true, message: "first" })
        yield* settle
        yield* TestClock.adjust(Duration.millis(1000))
        yield* settle
        expect(h.toasts.length).toBe(1)
        yield* notice.note("mcp:b", { enabled: true, message: "second" })
        yield* settle
        yield* TestClock.adjust(Duration.millis(100))
        yield* settle
        expect(h.toasts.length).toBe(1)
        yield* TestClock.adjust(Duration.millis(1000))
        yield* settle
        expect(h.toasts.length).toBe(1)
        yield* TestClock.adjust(Duration.millis(4000))
        yield* settle
        expect(h.toasts.length).toBe(2)
        expect(h.toasts[1].message).toBe("second")
      }),
    )
  })
})
