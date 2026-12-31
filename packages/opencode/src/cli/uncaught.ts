// An error that nothing awaits ends a Bun process with exit code 1 when it runs from source. The compiled program goes on,
// but writes the raw error over the screen and gives exit code 1 to a `run` whose work is done (both measured, Bun 1.4.5).
// In a process that carries sessions it is logged and changes nothing else.
// Reference: MiMo 0.1.12 packages/opencode/src/index.ts:48-58 (every command) and opencode 2.5.0 packages/cli/src/index.ts:127.
// Hordecode: short commands keep the exit, since they have nothing to save and could wait forever on the lost promise.
import { Log } from "@opencode-ai/core/util"
import { errorMessage } from "@/util/error"

const CARRIES_SESSIONS = new Set(["", "run", "serve", "web", "acp", "attach"])

export function carriesSessions(command: unknown) {
  return CARRIES_SESSIONS.has(String(command ?? ""))
}

/** A repeating error (a timer, a stream) is written the 1st, 2nd, 4th, 8th ... time, so it cannot fill the disk. */
export function counter() {
  const seen = new Map<string, number>()
  return (key: string) => {
    if (!seen.has(key) && seen.size >= 200) seen.clear()
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    return { count, write: (count & (count - 1)) === 0 }
  }
}

export function install(service: string, notify?: (line: string) => void) {
  const log = Log.create({ service })
  const count = counter()
  const report = (kind: string) => (error: unknown) => {
    const text = error instanceof Error ? (error.stack ?? error.message) : errorMessage(error)
    const seen = count(text)
    if (!seen.write) return
    try {
      log.error(kind, { error: text, count: seen.count })
      if (seen.count === 1) notify?.(`An internal error was logged and the work goes on: ${errorMessage(error).split("\n")[0]}`)
    } catch {
      // The report itself must never raise the next uncaught error.
    }
  }
  const rejection = report("unhandledRejection")
  const exception = report("uncaughtException")
  process.on("unhandledRejection", rejection)
  process.on("uncaughtException", exception)
  // Without `notify` the full screen is up: the runtime's own warning text (too many listeners, deprecations) would be
  // printed over it. Its printer is the listener that is removed here.
  const warning = (error: Error) => {
    if (count(error.message).write) log.warn("process warning", { warning: error.stack ?? error.message })
  }
  if (!notify) {
    process.removeAllListeners("warning")
    process.on("warning", warning)
  }
  return () => {
    process.off("warning", warning)
    process.off("unhandledRejection", rejection)
    process.off("uncaughtException", exception)
  }
}

/** Nobody reads the output any more (a closed pipe or terminal): end, as before, instead of writing into nothing. */
export function endWithOutput(stream: NodeJS.WriteStream = process.stdout, exit: (code: number) => void = process.exit) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE" || error.code === "EIO") exit(1)
  })
}

export * as Uncaught from "./uncaught"
