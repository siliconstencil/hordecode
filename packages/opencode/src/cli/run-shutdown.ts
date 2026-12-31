// `run` returns from its handler and effect-cmd.ts (PARITY) then disposes the instance with no bound, as does the
// legacy cli/bootstrap.ts (upstream v1.19.5 packages/opencode/src/cli/effect-cmd.ts, cli/bootstrap.ts:9). A disposer that
// never settles would keep the process alive after the answer was printed. This bounds the wait the way upstream's
// tui.ts:265 bounds the worker shutdown (withTimeout(..., 5000)): after the handler returns, the process exits with
// its current exit code once the grace period has passed. The timer is unref'd so a normal exit is never delayed.
export const SHUTDOWN_GRACE_MS = 5000

export function armShutdownWatchdog(input?: { ms?: number; exit?: (code: number) => void }) {
  const exit = input?.exit ?? ((code: number) => process.exit(code))
  const timer = setTimeout(() => exit(typeof process.exitCode === "number" ? process.exitCode : 0), input?.ms ?? SHUTDOWN_GRACE_MS)
  timer.unref?.()
  return timer
}

// The TUI shutdown path is bounded step by step (plugin dispose 3 s, worker
// shutdown 5 s), but a new awaited step must not be able to keep the process
// alive forever. Unlike the run watchdog this timer is not unref'd: the whole
// point is to fire while the main promise is still pending. A normal exit calls
// process.exit() first. Ported from opencode 2.2.5 packages/cli/src/shutdown-deadline.ts
// (10 s deadline, stderr note before exiting).
export const TUI_SHUTDOWN_DEADLINE_MS = 10_000

export function armShutdownDeadline(input?: {
  ms?: number
  exit?: (code: number) => void
  write?: (text: string) => void
}) {
  const ms = input?.ms ?? TUI_SHUTDOWN_DEADLINE_MS
  const exit = input?.exit ?? ((code: number) => process.exit(code))
  const write = input?.write ?? ((text: string) => process.stderr.write(text))
  return setTimeout(() => {
    write(`Shutdown did not finish within ${Math.ceil(ms / 1000)}s; exiting.\n`)
    exit(typeof process.exitCode === "number" ? process.exitCode : 0)
  }, ms)
}
