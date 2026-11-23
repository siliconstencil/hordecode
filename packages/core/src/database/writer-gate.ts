import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import { Log } from "@opencode-ai/core/util"

// DBX: a transaction on the Effect client holds a write lock for its whole body.
// Hot-path legacy writes (session create/delete, spawn, registry, import) wait
// here, yielding the JS thread, instead of blocking on SQLite's busy handler.
const log = Log.create({ service: "dbx.writer-gate" })
const DEADLINE = "10 seconds"

let active = 0
const waiters = new Set<() => void>()

export function enter() {
  active++
}

export function exit() {
  active--
  if (active > 0) return
  active = 0
  for (const wake of waiters) wake()
  waiters.clear()
}

// Bounded so a gated write reached from inside a transaction (or a missed
// exit()) cannot hang forever: after the deadline the SQLite busy handler and
// the statement retry take over.
export function waitIdle(tag = "unknown"): Effect.Effect<void> {
  return Effect.suspend(() => {
    if (active === 0) return Effect.void
    let resolve!: () => void
    const parked = new Promise<void>((done) => {
      resolve = done
      waiters.add(done)
    })
    return Effect.promise(() => parked).pipe(
      Effect.timeoutOption(DEADLINE),
      Effect.flatMap((result) =>
        Option.isNone(result)
          ? Effect.sync(() =>
              log.warn("writer gate wait deadline exceeded; proceeding to SQLite busy handler", { active, tag }),
            )
          : Effect.void,
      ),
      Effect.ensuring(Effect.sync(() => waiters.delete(resolve))),
    )
  })
}

export function idle(tag = "unknown"): Promise<void> {
  if (active === 0) return Promise.resolve()
  return new Promise((resolve) => {
    const deadline = setTimeout(() => {
      waiters.delete(wake)
      log.warn("writer gate wait deadline exceeded; proceeding to SQLite busy handler", { active, tag })
      resolve()
    }, 10_000)
    deadline.unref?.()
    const wake = () => {
      clearTimeout(deadline)
      waiters.delete(wake)
      resolve()
    }
    waiters.add(wake)
  })
}
