import { createOpencodeClient } from "@opencode-ai/sdk/v2"
import type { GlobalEvent } from "@opencode-ai/sdk/v2"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Log } from "@opencode-ai/core/util"
import { createSimpleContext } from "./helper"
import { batch, createSignal, onCleanup, onMount } from "solid-js"

const log = Log.create({ service: "tui.sdk" })
const SSE_CONNECT_TIMEOUT_MS = 5_000
const SSE_IDLE_TIMEOUT_MS = 45_000
const EVENTS_SUBSCRIBE_TIMEOUT_MS = 10_000
const SSE_MAX_RECONNECT_ATTEMPTS = 15

export type ConnectionState = "connecting" | "connected" | "reconnecting" | "disconnected"

function formatTimeout(ms: number) {
  return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`
}

function abortableSleep(ms: number, signals: AbortSignal[]) {
  return new Promise<void>((resolve) => {
    if (signals.some((signal) => signal.aborted)) return resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      if (timer) clearTimeout(timer)
      for (const signal of signals) signal.removeEventListener("abort", done)
      resolve()
    }
    timer = setTimeout(done, ms)
    for (const signal of signals) signal.addEventListener("abort", done, { once: true })
  })
}

async function withAttemptTimeout<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  timeoutMs: number,
  onTimeout: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          onTimeout()
          reject(new Error(`timed out after ${formatTimeout(timeoutMs)}`))
        }, timeoutMs)
        timer.unref?.()
        onAbort = () => reject(new Error("aborted"))
        if (signal.aborted) onAbort()
        else signal.addEventListener("abort", onAbort, { once: true })
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal.removeEventListener("abort", onAbort)
  }
}

export type EventSource = {
  subscribe: (handler: (event: GlobalEvent) => void) => Promise<() => void>
}

// Bounded SSE connect/idle/backoff, reconnect attempts, and event subscription timing (opencode 1.19.6 packages/tui/src/context/sdk.tsx:62-63,101-181).
export type SDKTimeouts = {
  sseConnectMs?: number
  sseIdleMs?: number
  sseRetryMs?: number
  sseMaxRetryMs?: number
  subscribeMs?: number
  maxRetries?: number
}

export const { use: useSDK, provider: SDKProvider } = createSimpleContext({
  name: "SDK",
  init: (props: {
    url: string
    directory?: string
    fetch?: typeof fetch
    headers?: RequestInit["headers"]
    events?: EventSource
    timeouts?: SDKTimeouts
  }) => {
    const abort = new AbortController()
    let sse: AbortController | undefined
    const timeouts = props.timeouts ?? {}
    const sseConnectMs = timeouts.sseConnectMs ?? SSE_CONNECT_TIMEOUT_MS
    const sseIdleMs = timeouts.sseIdleMs ?? SSE_IDLE_TIMEOUT_MS
    const subscribeMs = timeouts.subscribeMs ?? EVENTS_SUBSCRIBE_TIMEOUT_MS
    const [connection, setConnection] = createSignal<ConnectionState>("connecting")
    const updateConnection = (next: ConnectionState, detail?: Record<string, unknown>) => {
      if (connection() === next) return
      setConnection(next)
      if (next === "reconnecting") log.error("sse loop failed, will reconnect", { state: next, ...detail })
      else log.info(`sse connection state: ${next}`, { state: next, ...detail })
    }

    let currentDirectory = props.directory

    function createSDK(directory: string | undefined) {
      return createOpencodeClient({
        baseUrl: props.url,
        signal: abort.signal,
        directory,
        fetch: props.fetch,
        headers: props.headers,
      })
    }

    let sdk = createSDK(currentDirectory)

    const handlers = new Set<(event: GlobalEvent) => void>()
    const emitter = {
      emit(_type: "event", event: GlobalEvent) {
        for (const handler of handlers) {
          try {
            handler(event)
          } catch (error) {
            log.error("event handler failed", { error })
          }
        }
      },
      on(_type: "event", handler: (event: GlobalEvent) => void) {
        handlers.add(handler)
        return () => {
          handlers.delete(handler)
        }
      },
    }

    let queue: GlobalEvent[] = []
    let timer: Timer | undefined
    let last = 0
    const retryDelay = timeouts.sseRetryMs ?? 1000
    const maxRetryDelay = timeouts.sseMaxRetryMs ?? 30000
    const maxRetries = timeouts.maxRetries ?? SSE_MAX_RECONNECT_ATTEMPTS

    const flush = () => {
      if (queue.length === 0) return
      const events = queue
      queue = []
      timer = undefined
      last = Date.now()
      // Batch all event emissions so all store updates result in a single render
      batch(() => {
        for (const event of events) {
          try {
            emitter.emit("event", event)
          } catch (error) {
            log.error("flush emit failed", { error })
          }
        }
      })
    }

    const handleEvent = (event: GlobalEvent) => {
      try {
        queue.push(event)
        const elapsed = Date.now() - last

        if (timer) return
        // If we just flushed recently (within 16ms), batch this with future events
        // Otherwise, process immediately to avoid latency
        if (elapsed < 16) {
          timer = setTimeout(flush, 16)
          return
        }
        flush()
      } catch (error) {
        log.error("handleEvent failed", { error })
      }
    }

    function startSSE() {
      sse?.abort()
      const ctrl = new AbortController()
      sse = ctrl
      ;(async () => {
        let attempt = 0
        while (true) {
          if (abort.signal.aborted || ctrl.signal.aborted) break
          const attemptCtrl = new AbortController()
          const stopAttempt = () => attemptCtrl.abort()
          if (abort.signal.aborted || ctrl.signal.aborted) attemptCtrl.abort()
          else {
            abort.signal.addEventListener("abort", stopAttempt, { once: true })
            ctrl.signal.addEventListener("abort", stopAttempt, { once: true })
          }
          let timedOut: "connect" | "idle" | undefined
          let iterator: AsyncIterator<GlobalEvent> | undefined
          let connectedAt: number | undefined

          try {
            const events = await sdk.global.event({
              signal: attemptCtrl.signal,
              sseMaxRetryAttempts: 0,
            })

            if (Flag.HORDECODE_EXPERIMENTAL_WORKSPACES) {
              // Start syncing workspaces, it's important to do this after
              // we've started listening to events
              await sdk.sync.start().catch((error) => {
                log.error("sync start failed", { error })
              })
            }

            iterator = events.stream[Symbol.asyncIterator]()
            let started = false
            while (true) {
              const next = await withAttemptTimeout(
                iterator.next(),
                attemptCtrl.signal,
                started ? sseIdleMs : sseConnectMs,
                () => {
                  timedOut = started ? "idle" : "connect"
                  attemptCtrl.abort()
                },
              )
              if (!started) {
                started = true
                connectedAt = Date.now()
                updateConnection("connected")
              }
              if (next.done) break
              try {
                handleEvent(next.value)
              } catch (error) {
                log.error("handleEvent iteration failed", { error })
              }
            }
            if (abort.signal.aborted || ctrl.signal.aborted) break
            if (timedOut) {
              log.warn(`sse ${timedOut} timeout, will reconnect`, {
                timeoutMs: timedOut === "idle" ? sseIdleMs : sseConnectMs,
              })
            }
            // Stream ended cleanly — reconnect with backoff
            updateConnection("reconnecting", { reason: "stream ended", attempt: attempt + 1 })
          } catch (error) {
            if (abort.signal.aborted || ctrl.signal.aborted) break
            if (timedOut) {
              log.warn(`sse ${timedOut} timeout, will reconnect`, {
                timeoutMs: timedOut === "idle" ? sseIdleMs : sseConnectMs,
              })
            }
            updateConnection(
              "reconnecting",
              timedOut
                ? {
                    reason: `${timedOut} timeout`,
                    timeoutMs: timedOut === "idle" ? sseIdleMs : sseConnectMs,
                    attempt: attempt + 1,
                  }
                : { error, attempt: attempt + 1 },
            )
          } finally {
            abort.signal.removeEventListener("abort", stopAttempt)
            ctrl.signal.removeEventListener("abort", stopAttempt)
            if (iterator && attemptCtrl.signal.aborted) Promise.resolve(iterator.return?.()).catch(() => {})
          }

          if (timer) clearTimeout(timer)
          if (queue.length > 0) {
            try {
              flush()
            } catch (error) {
              log.error("flush after sse error failed", { error })
            }
          }
          if (connectedAt !== undefined && Date.now() - connectedAt >= maxRetryDelay) attempt = 0
          attempt += 1
          if (abort.signal.aborted || ctrl.signal.aborted) break
          if (attempt > maxRetries) {
            updateConnection("disconnected", { reason: "reconnect attempts exhausted", attempt: maxRetries })
            log.error(`sse reconnect gave up after ${maxRetries} attempts`)
            break
          }

          // Exponential backoff
          const backoff = Math.min(retryDelay * 2 ** (attempt - 1), maxRetryDelay)
          await abortableSleep(backoff, [abort.signal, ctrl.signal])
        }
      })().catch((error) => {
        log.error("sse outer loop crashed", { error })
      })
    }

    onMount(() => {
      if (!props.events) {
        startSSE()
        return
      }
      let disposed = false
      let unsub: (() => void) | undefined
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined
      const stop = () => {
        disposed = true
        if (deadlineTimer) {
          clearTimeout(deadlineTimer)
          deadlineTimer = undefined
        }
        if (unsub) {
          const fn = unsub
          unsub = undefined
          fn()
        }
      }
      onCleanup(stop)
      const subscription = Promise.resolve(props.events.subscribe(handleEvent))
      const deadline = new Promise<undefined>((resolve) => {
        deadlineTimer = setTimeout(() => {
          deadlineTimer = undefined
          resolve(undefined)
        }, subscribeMs)
        deadlineTimer.unref?.()
      })
      Promise.race([subscription, deadline])
        .then(async (resolved) => {
          if (deadlineTimer) {
            clearTimeout(deadlineTimer)
            deadlineTimer = undefined
          }
          if (!resolved) {
            log.error(`event subscription timed out after ${formatTimeout(subscribeMs)}`)
            if (props.url) startSSE()
            subscription.then(
              (late) => {
                late()
              },
              (error) => {
                log.error("event subscription failed", { error })
              },
            )
            return
          }
          if (disposed) {
            resolved()
            return
          }
          unsub = resolved
          if (Flag.HORDECODE_EXPERIMENTAL_WORKSPACES) {
            // Start syncing workspaces, it's important to do this after
            // we've started listening to events
            await sdk.sync.start().catch((error) => {
              log.error("sync start failed", { error })
            })
          }
        })
        .catch((error) => {
          if (deadlineTimer) {
            clearTimeout(deadlineTimer)
            deadlineTimer = undefined
          }
          log.error("event subscription failed", { error })
          if (props.url) startSSE()
        })
    })

    onCleanup(() => {
      updateConnection("disconnected")
      abort.abort()
      sse?.abort()
      if (timer) clearTimeout(timer)
      handlers.clear()
    })

    return {
      get client() {
        return sdk
      },
      get directory() {
        return currentDirectory
      },
      get connection() {
        return connection()
      },
      switchDirectory(next: string) {
        currentDirectory = next
        sdk = createSDK(next)
      },
      event: emitter,
      fetch: props.fetch ?? fetch,
      url: props.url,
    }
  },
})
