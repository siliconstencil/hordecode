// Hordecode-own (/recover). When the instance shuts down (terminal closed, /exit, instance dispose) its
// run-state finalizer cancels every runner; the turn used to be stored as "Aborted", the same text as the user's own
// Esc, so /recover could not tell them apart (terminal close -> "Aborted"). The finalizer marks the
// sessions it stops; the interrupt handlers then store STOPPED_TEXT. A user cancel never goes through the finalizer.

export const STOPPED_TEXT = "interrupted (Hordecode stopped)"

const stopping = new Set<string>()
// Set at process shutdown (cli/tui/worker.ts shutdown, cli/serve-shutdown.ts), not on a config-reload dispose. The runner fibers are
// interrupted by their scope before the run-state finalizer runs (still "Aborted"), so the per-session
// mark alone is too late; this flag is set first and is never cleared, the process is ending.
let shuttingDown = false

export function markShutdown() {
  shuttingDown = true
}

export function markStopping(sessionID: string) {
  stopping.add(sessionID)
}

/** Abort reason for an interrupted turn of this session; consumes the mark. */
export function abortReason(sessionID: string): string {
  if (shuttingDown) return STOPPED_TEXT
  if (!stopping.has(sessionID)) return "Aborted"
  stopping.delete(sessionID)
  return STOPPED_TEXT
}
