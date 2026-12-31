import fs from "fs"
import path from "path"
import { Global } from "@opencode-ai/core/global"

// Hordecode-own: each TUI process renders only its own server's events, so a session
// open in two windows silently diverges. Every TUI process writes one small marker naming the session it shows;
// another process showing the same session warns. One file per process, rewritten on session change, removed on
// leave/exit; a marker of a dead pid is ignored. No database change, no peer setting needed.

export const POLL_MS = 3_000

export function dir(base = Global.Path.state) {
  return path.join(base, "open-sessions")
}

function file(base: string, pid: number) {
  return path.join(dir(base), `${pid}.json`)
}

function alive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

export function mark(sessionID: string, base = Global.Path.state, pid = process.pid) {
  try {
    fs.mkdirSync(dir(base), { recursive: true })
    fs.writeFileSync(file(base, pid), JSON.stringify({ sessionID, pid, at: Date.now() }))
  } catch {}
}

export function clear(sessionID: string, base = Global.Path.state, pid = process.pid) {
  try {
    const current = JSON.parse(fs.readFileSync(file(base, pid), "utf8")) as { sessionID?: string }
    if (current.sessionID === sessionID) fs.rmSync(file(base, pid), { force: true })
  } catch {}
}

// Other live processes that show this session.
export function others(sessionID: string, base = Global.Path.state, pid = process.pid, isAlive = alive): number[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir(base))
  } catch {
    return []
  }
  const found: number[] = []
  for (const name of names) {
    if (!name.endsWith(".json")) continue
    try {
      const row = JSON.parse(fs.readFileSync(path.join(dir(base), name), "utf8")) as { sessionID?: string; pid?: number }
      if (typeof row.pid !== "number" || row.pid === pid) continue
      // A marker left by a process that died without cleanup: drop it so the folder stays small.
      if (!isAlive(row.pid)) {
        fs.rmSync(path.join(dir(base), name), { force: true })
        continue
      }
      if (row.sessionID === sessionID) found.push(row.pid)
    } catch {}
  }
  return found
}

export function warning(pids: number[]) {
  if (pids.length === 0) return undefined
  const who = pids.length === 1 ? `another window (pid ${pids[0]})` : `${pids.length} other windows`
  return `This session is also open in ${who}. Messages typed there do not appear here until you reopen it; keep one window per session.`
}
