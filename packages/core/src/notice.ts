// Background info/warning notices with edge-triggered keys and burst coalescing.
import { Bus } from "@opencode-ai/bus"
import { TuiEvent } from "@opencode-ai/cli/cmd/tui/event"
import { Clock, Context, Effect, Layer, Queue } from "effect"

export interface NoticeOptions {
  enabled: boolean
  message: string
  title?: string
  duration?: number
  // Fork addition: a note may be informational (default warning).
  variant?: "info" | "warning"
}

export interface Interface {
  note(key: string, options: NoticeOptions): Effect.Effect<void>
  recovered(key: string, options: NoticeOptions): Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Notice") {}

const WINDOW_MS = 1000
const GAP_MS = 5000
const MAX_LINES = 4
const INFO_DURATION = 5000
const WARNING_DURATION = 8000

type Item = {
  at: number
  message: string
  title?: string
  variant: "info" | "warning"
  duration: number
}

export const layer: Layer.Layer<Service, never, Bus.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const queue = yield* Queue.unbounded<Item>()
    const active = new Map<string, true>()
    let lastPublishedAt: number | undefined

    const flush = Effect.gen(function* () {
      while (true) {
        const first = yield* Queue.take(queue)
        const startedAt = yield* Clock.currentTimeMillis
        const remaining = first.at + WINDOW_MS - startedAt
        if (remaining > 0) yield* Effect.sleep(remaining)
        // Queue.clear drains buffered items without waiting; Queue.takeAll suspends on an empty queue.
        const rest = yield* Queue.clear(queue)
        const items = [first, ...Array.from(rest)]
        const now = yield* Clock.currentTimeMillis
        if (lastPublishedAt !== undefined) {
          const wait = GAP_MS - (now - lastPublishedAt)
          if (wait > 0) yield* Effect.sleep(wait)
        }
        const warning = items.some((item) => item.variant === "warning")
        const lines = items.slice(0, MAX_LINES).map((item) => item.message)
        const message =
          items.length > MAX_LINES
            ? `${lines.join("; ")}; +${items.length - MAX_LINES} more`
            : lines.join("; ")
        yield* bus.publish(TuiEvent.ToastShow, {
          message,
          variant: warning ? "warning" : "info",
          duration: warning ? WARNING_DURATION : INFO_DURATION,
          ...(items.length === 1 && first.title ? { title: first.title } : {}),
          // Every line of the burst, so the TUI notice history keeps what "+N more" hides.
          ...(items.length > 1 ? { details: items.map((item) => item.message) } : {}),
        })
        lastPublishedAt = yield* Clock.currentTimeMillis
      }
    })
    yield* Effect.forkScoped(flush, { startImmediately: true })

    const enqueue = (item: Omit<Item, "at">) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((at) => Queue.offer(queue, { ...item, at })),
        Effect.asVoid,
      )

    return Service.of({
      note: (key, options) =>
        Effect.suspend(() => {
          if (!options.enabled) return Effect.void
          if (active.has(key)) return Effect.void
          active.set(key, true)
          return enqueue({
            message: options.message,
            title: options.title,
            variant: options.variant ?? "warning",
            duration: options.duration ?? (options.variant === "info" ? INFO_DURATION : WARNING_DURATION),
          })
        }),
      recovered: (key, options) =>
        Effect.suspend(() => {
          if (!options.enabled) return Effect.void
          if (!active.has(key)) return Effect.void
          active.delete(key)
          return enqueue({
            message: options.message,
            title: options.title,
            variant: "info",
            duration: options.duration ?? INFO_DURATION,
          })
        }),
    })
  }),
)

export * as Notice from "./notice"
