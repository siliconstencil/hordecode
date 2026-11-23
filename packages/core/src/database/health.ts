export * as DatabaseHealth from "./health"

// Process-local count of SQLite BUSY/LOCKED observations. It is reset when the
// process exits; `db status` in a long-lived serve/TUI process reports live
// contention, a one-shot CLI reports what that process saw.
let busy = 0

export function recordBusy() {
  busy++
}

export function busyErrors() {
  return busy
}

export function resetBusyForTest() {
  busy = 0
}
