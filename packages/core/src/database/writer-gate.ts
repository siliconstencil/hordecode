import * as Effect from "effect/Effect"
import { Log } from "@opencode-ai/core/util"

// DBX: a transaction on the Effect client holds a write lock for its whole body.
// Hot-path legacy writes (session create/delete, spawn, registry, import) wait
// here, yielding the JS thread, instead of blocking on SQLite's busy handler.
const log = Log.create({ service: "dbx.writer-gate" })
const DEADLINE_MS = 10_000

let active = 0
const waiters = new Set<() => void>()

export function enter() {
  active++
}

export function exit() {
  active--
  if (active > 0) return
  active = 0
  const pending = [...waiters]
  waiters.clear()
  for (const wake of pending) wake()
}

function park(remaining: number): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      waiters.delete(wake)
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(wake, remaining)
    timer.unref?.()
    waiters.add(wake)
  })
}

// A wake is not permission to write: another transaction may have started
// between exit() and this waiter's continuation, so re-check `active` and park
// again. The overall wait stays bounded by the deadline so a gated write
// reached from inside a transaction (or a missed exit()) cannot hang forever;
// after it the SQLite busy handler and the statement retry take over.
async function waitUntilIdle(tag: string) {
  const deadline = performance.now() + DEADLINE_MS
  while (active > 0) {
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      log.warn("writer gate wait deadline exceeded; proceeding to SQLite busy handler", { active, tag })
      return
    }
    await park(remaining)
  }
}

export function waitIdle(tag = "unknown"): Effect.Effect<void> {
  return Effect.suspend(() => (active === 0 ? Effect.void : Effect.promise(() => waitUntilIdle(tag))))
}

export function idle(tag = "unknown"): Promise<void> {
  if (active === 0) return Promise.resolve()
  return waitUntilIdle(tag)
}
