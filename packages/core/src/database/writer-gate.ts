import * as Effect from "effect/Effect"

// DBX: a transaction on the Effect client holds a write lock for its whole body.
// Hot-path legacy writes (session create/delete, spawn, registry, import) wait
// here, yielding the JS thread, instead of blocking on SQLite's busy handler.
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

export const waitIdle: Effect.Effect<void> = Effect.suspend(() =>
  active === 0 ? Effect.void : Effect.sleep("5 millis").pipe(Effect.andThen(waitIdle)),
)

export function idle(): Promise<void> {
  if (active === 0) return Promise.resolve()
  return new Promise((resolve) => waiters.add(resolve))
}
