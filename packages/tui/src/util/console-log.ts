import { format } from "node:util"

const REPEAT_MS = 60_000

/**
 * Also sends what the TUI writes to console.error to the log file. The renderer reports a failed frame, an uncaught
 * exception and an unhandled rejection there only, in an overlay that is hidden and cannot be drawn once frames fail
 * (opentui 0.4.5 CliRenderer.handleError, reportNativeRenderFailure). A repeated text is written once a minute with
 * the number of repeats, because a failing frame reports itself on every key.
 */
export function logConsoleErrors(write: (message: string, extra: { repeats: number }) => void, now = Date.now) {
  const target = globalThis.console
  const original = target.error
  const seen = new Map<string, { at: number; repeats: number }>()
  target.error = (...args: unknown[]) => {
    original.apply(target, args)
    const text = args.map((arg) => (arg instanceof Error ? (arg.stack ?? arg.message) : format(arg))).join(" ")
    const last = seen.get(text)
    if (last && now() - last.at < REPEAT_MS) {
      last.repeats++
      return
    }
    if (seen.size > 200) seen.clear()
    seen.set(text, { at: now(), repeats: 0 })
    write(text.slice(0, 4000), { repeats: last?.repeats ?? 0 })
  }
  return () => {
    target.error = original
  }
}
