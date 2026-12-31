import { createSignal } from "solid-js"
import { Log } from "@opencode-ai/core/util"
import type { UsageLimitsGo } from "@opencode-ai/sdk/v2"

// The OpenCode Go meters (server route /hordecode/usage/go, session-independent) shared by every TUI
// surface: the sidebar panel and the /usage dialog read one store, so they never multiply requests. The server also
// caches for 60 s; this side skips a load that lands inside FRESH_MS unless it is forced (dialog open).

export type GoUsageState = {
  /** loading: not answered yet; none: no Go key; unavailable: the last request failed (older meters are kept). */
  status: "loading" | "ready" | "none" | "unavailable"
  data: UsageLimitsGo | undefined
  /** Why the last refresh failed, and when the kept meters were last fresh. */
  reason?: string
  at?: number
}

type GoClient = { usage: { go: () => Promise<{ data?: unknown; error?: unknown }> } }

export const FRESH_MS = 30_000
export const GO_USAGE_TIMEOUT_MS = 10_000

const log = Log.create({ service: "tui.go-usage" })

const initial: GoUsageState = { status: "loading", data: undefined }
const [state, setState] = createSignal<GoUsageState>(initial)
let fetchedAt = 0
let lastSuccessAt = 0
let inflight: Promise<void> | undefined

export const goUsage = state

export function resetGoUsage() {
  setState(initial)
  fetchedAt = 0
  lastSuccessAt = 0
  inflight = undefined
}

export function loadGoUsage(client: GoClient, options?: { force?: boolean; timeoutMs?: number }) {
  if (inflight) return inflight
  if (!options?.force && fetchedAt > 0 && Date.now() - fetchedAt < FRESH_MS) return Promise.resolve()
  const timeoutMs = options?.timeoutMs ?? GO_USAGE_TIMEOUT_MS
  inflight = withTimeout(client.usage.go(), timeoutMs)
    .then((res) => {
      if (res.error) setState(unavailable(res.error))
      else if (res.data === null || res.data === undefined) setState({ status: "none", data: undefined })
      else {
        lastSuccessAt = Date.now()
        setState({ status: "ready", data: res.data as UsageLimitsGo })
      }
    })
    .catch((error) => {
      log.warn("go usage request failed", { reason: errorReason(error) })
      setState(unavailable(error))
    })
    .finally(() => {
      fetchedAt = Date.now()
      inflight = undefined
    })
  return inflight
}

function withTimeout<T>(promise: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`usage request timed out after ${ms}ms`)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function unavailable(error: unknown): GoUsageState {
  const reason = errorReason(error)
  const at = lastSuccessAt > 0 ? lastSuccessAt : undefined
  return { status: "unavailable", data: state().data, reason, at }
}

function errorReason(error: unknown): string {
  if (typeof error === "string" && error) return error
  if (typeof error === "object" && error !== null) {
    if ("message" in error && typeof error.message === "string" && error.message) return error.message
    if ("data" in error && typeof error.data === "object" && error.data !== null) {
      if ("message" in error.data && typeof error.data.message === "string" && error.data.message) return error.data.message
    }
  }
  return "request failed"
}
