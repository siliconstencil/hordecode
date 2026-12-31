import path from "path"
import os from "os"
import { realpathSync, statSync } from "fs"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"

// Per-session record of the files the model has read or written, with the file's mtime and size at that
// moment. It lives outside the message history, so compaction does not erase it, and it lets an edit be
// refused when the file changed on disk afterwards. In memory only: a restarted process falls back to
// scanning the conversation for read calls (read-state.ts).

export type Entry = { mtimeMs: number; size: number }

const MAX_SESSIONS = 200
const MAX_FILES = 2000
const ledgers = new Map<string, Map<string, Entry>>()

// Tools whose successful call leaves the model with the file's current contents in mind: a read shows
// them, a write or edit produced them.
const RECORDED = new Set([
  "read",
  "hashline_read",
  "write",
  "edit",
  "multiedit",
  "hashline_edit",
  "notebook_edit",
  "apply_patch",
])
const PATH_KEYS = ["filePath", "file_path", "path", "notebookPath", "notebook_path"]

// apply_patch has no path argument: its targets are the hunk headers in patchText, plus
// any "*** Move to:" destination. Record every one, so a later edit or write of a
// patched or moved file is known and does not need a redundant read.
export function applyPatchPaths(input: unknown): string[] {
  if (!input || typeof input !== "object") return []
  const patchText = (input as Record<string, unknown>).patchText
  if (typeof patchText !== "string") return []
  const paths: string[] = []
  for (const line of patchText.split(/\r?\n/)) {
    const match =
      /^\*\*\* (?:Add|Update|Delete) File:\s*(.+?)\s*$/.exec(line) ?? /^\*\*\* Move to:\s*(.+?)\s*$/.exec(line)
    if (match) paths.push(match[1]!)
  }
  return paths
}

function applyPatchResultPaths(result: unknown): string[] {
  if (!result || typeof result !== "object") return []
  const files = (result as Record<string, unknown>).files
  if (!Array.isArray(files)) return []
  return files.flatMap((file) => {
    if (!file || typeof file !== "object") return []
    const entry = file as Record<string, unknown>
    return [entry.filePath, entry.movePath].filter((value): value is string => typeof value === "string")
  })
}

function home(): string {
  return (process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME) ?? os.homedir()
}

function expandHome(input: string): string {
  if (input === "~") return home()
  if (input.startsWith("~/") || (process.platform === "win32" && input.startsWith("~\\")))
    return path.join(home(), input.slice(2))
  return input
}

// Resolve symlinks and `.`/`..`/duplicate separators so every spelling of one
// file lands on the same key. A path that does not exist yet still resolves:
// realpath the deepest existing ancestor and re-append the missing tail.
function canonical(input: string): string {
  const absolute = path.resolve(input)
  try {
    return realpathSync.native(absolute)
  } catch {
    const parent = path.dirname(absolute)
    if (parent === absolute) return absolute
    return path.join(canonical(parent), path.basename(absolute))
  }
}

export function canonicalPath(sessionID: string, input: string, cwd?: string): string | undefined {
  const expanded = expandHome(input)
  let abs: string
  if (path.isAbsolute(expanded)) abs = expanded
  else {
    if (cwd === undefined) return undefined
    try {
      abs = path.resolve(SessionCwd.get(sessionID as never, cwd), expanded)
    } catch {
      return undefined
    }
  }
  const resolved = canonical(abs)
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

// read-state rebuilds a ledger entry from a persisted read part and needs
// the same mtime/size comparison the ledger uses.
export function stat(file: string): Entry | undefined {
  const info = statSync(file, { throwIfNoEntry: false })
  return info?.isFile() ? { mtimeMs: info.mtimeMs, size: info.size } : undefined
}

/** Records the current state of the file(s) a finished tool call touched. Calls to other tools are ignored. */
export function note(input: { sessionID: string; tool: string; args: unknown; cwd?: string; result?: unknown }) {
  if (!RECORDED.has(input.tool) || !input.args || typeof input.args !== "object") return
  const args = input.args as Record<string, unknown>
  const paths =
    input.tool === "apply_patch"
      ? (() => {
          const fromResult = applyPatchResultPaths(input.result)
          return fromResult.length > 0 ? fromResult : applyPatchPaths(args)
        })()
      : PATH_KEYS.map((key) => args[key]).filter((value): value is string => typeof value === "string")
  for (const given of new Set(paths)) {
    const file = canonicalPath(input.sessionID, given, input.cwd)
    const entry = file === undefined ? undefined : stat(file)
    if (file === undefined || entry === undefined) continue
    const ledger = ledgers.get(input.sessionID) ?? new Map<string, Entry>()
    ledgers.delete(input.sessionID)
    ledger.delete(file)
    ledger.set(file, entry)
    if (ledger.size > MAX_FILES) ledger.delete(ledger.keys().next().value as string)
    ledgers.set(input.sessionID, ledger)
    if (ledgers.size > MAX_SESSIONS) ledgers.delete(ledgers.keys().next().value as string)
  }
}

export type Check = "unknown" | "current" | "changed"

/** Whether `file` is unchanged since this session last read or wrote it, changed since, or never recorded. */
export function check(sessionID: string, file: string): Check {
  const recorded = ledgers.get(sessionID)?.get(file)
  if (!recorded) return "unknown"
  const now = stat(file)
  if (!now) return "current"
  return now.mtimeMs === recorded.mtimeMs && now.size === recorded.size ? "current" : "changed"
}

/**
 * Copies the parent's records to a full-context child at its fork point. The child inherits the
 * parent's messages, so a file the parent read is already in its context; the ledger entry lets its
 * first edit pass without a redundant read. Later notes from the child overwrite inherited entries.
 */
export function fork(fromSessionID: string, toSessionID: string) {
  const inherited = ledgers.get(fromSessionID)
  if (!inherited) return
  const ledger = ledgers.get(toSessionID) ?? new Map<string, Entry>()
  for (const [file, entry] of inherited) if (!ledger.has(file)) ledger.set(file, entry)
  ledgers.set(toSessionID, ledger)
  if (ledgers.size > MAX_SESSIONS) ledgers.delete(ledgers.keys().next().value as string)
}

export function clear(sessionID: string) {
  ledgers.delete(sessionID)
}

export * as ReadLedger from "./read-ledger"
