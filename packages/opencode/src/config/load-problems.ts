// Hordecode-own: something the user set up (a skill, an instruction file, a plugin, an agent, a language server) could
// not be loaded. Upstream keeps going without a word, so the user believes it is active. Every such place reports here;
// one problem is shown once per process, and problems that arrive together share one notice.
import os from "os"
import path from "path"
import { GlobalBus } from "@/bus/global"
import { TuiEvent } from "@/server/tui-event"
import { isRecord } from "@/util/record"
import { Log } from "@opencode-ai/core/util"

const log = Log.create({ service: "load-problems" })
const BATCH_MS = 500
const LISTED = 3
// Config loads before the TUI listens, and an event nobody hears is lost: hold the notices until the TUI asks for
// diagnostics (its first call once mounted), or this long.
const TUI_WAIT_MS = 15_000
const seen = new Set<string>()
let batch: string[] = []
let timer: ReturnType<typeof setTimeout> | undefined
let uiReady = false
let sink: ((lines: string[]) => void) | undefined

/** The TUI is listening: show what was held back. */
export function loadProblemsReady() {
  uiReady = true
  if (batch.length > 0) schedule(BATCH_MS)
}

function schedule(ms: number) {
  clearTimeout(timer)
  timer = setTimeout(flush, ms)
  timer.unref?.()
}

// Paths inside the opened directory and the home directory are shown short; the log line keeps them whole.
function short(message: string) {
  return message.replaceAll("file://", "").replaceAll(process.cwd() + path.sep, "").replaceAll(os.homedir() + path.sep, "~" + path.sep)
}

export function reportLoadProblem(message: string) {
  if (seen.has(message)) return
  seen.add(message)
  if (Log.file() || Log.printing()) log.warn(message)
  batch.push(short(message))
  if (batch.length > 1) return
  schedule(uiReady || process.env["HORDECODE_TUI"] !== "1" ? BATCH_MS : TUI_WAIT_MS)
}

function flush() {
  const lines = batch
  batch = []
  if (lines.length === 0) return
  if (sink) return sink(lines)
  if (process.env["HORDECODE_TUI"] !== "1") {
    for (const line of lines) process.stderr.write(`warning: ${line}\n`)
    return
  }
  const rest = lines.length - LISTED
  GlobalBus.emit("event", {
    directory: process.cwd(),
    payload: {
      type: TuiEvent.ToastShow.type,
      properties: {
        title: "Not loaded",
        message: lines.slice(0, LISTED).join("; ") + (rest > 0 ? `; +${rest} more` : ""),
        variant: "warning",
        duration: 8000,
        ...(lines.length > 1 ? { details: lines } : {}),
      },
    },
  })
}

// One line, no stack: the log has the rest.
export function reason(error: unknown): string {
  // A NamedError keeps its text in data.message; its own message is only the name.
  // A tagged error (LSP initialize) may have no text itself, only a cause.
  if (error instanceof Error && !error.message && error.cause !== undefined) return reason(error.cause)
  const data = isRecord(error) && isRecord(error.data) ? error.data.message : undefined
  const text = typeof data === "string" ? data : error instanceof Error ? error.message : String(error)
  // A frontmatter error starts with the file's path, which the message already names.
  const line = text.split("\n")[0]!.replace(/^\/\S+\.md: /, "").replace(/:\s*$/, "").trim() || "it gave no reason"
  return line.length > 160 ? line.slice(0, 157) + "..." : line
}

export function _test(next?: (lines: string[]) => void) {
  sink = next
  seen.clear()
  clearTimeout(timer)
  uiReady = false
  batch = []
}
