import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js"
import { recapWakeDelay } from "./recap"

// Return recap wake clock (no upstream equivalent in opencode 1.19.6 or MiMo 0.1.11/0.1.12): one timer
// at lastActivity + gap, re-armed when lastActivity changes and cleared on cleanup. Reading the returned
// accessor inside the recap check re-runs it when the gap is reached on an idle open screen.
export function createRecapClock(lastActivity: Accessor<number>, gapMs?: number) {
  const [clock, setClock] = createSignal(0)
  createEffect(() => {
    const delay = recapWakeDelay({ lastActivity: lastActivity(), now: Date.now(), gapMs })
    if (delay === undefined) return
    const timer = setTimeout(() => setClock((n) => n + 1), delay)
    onCleanup(() => clearTimeout(timer))
  })
  return { clock, wake: () => setClock((n) => n + 1) }
}
