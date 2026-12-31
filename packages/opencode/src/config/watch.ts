// Config file watch: a hand edit of a config file reaches the running process and the agent.
// FORK_DELTA: adapted from opencode 2.5.0 packages/core/src/config/watch.ts (watch the config roots and the parent
// directories of config files, filter events to config inputs, reload after a quiet period). Hordecode keeps its
// 1.x loader, so a change reuses the existing UI path (global config invalidate + disposeAllWhenIdle), and the
// session status block then reports the changed state to the agent.
import { watch, type FSWatcher } from "fs"
import { createHash } from "crypto"
import { readFileSync, existsSync } from "fs"
import path from "path"

export const QUIET_MS = 500
export const NAMES = ["hordecode.jsonc", "hordecode.json", "opencode.jsonc", "opencode.json", "config.json"]

/** Directories to watch and the config files inside them that count as inputs. */
export function targets(directories: readonly string[], project: readonly string[]) {
  const dirs = [...new Set([...directories, ...project])].filter((dir) => existsSync(dir))
  return dirs.map((dir) => ({ dir, files: NAMES.map((name) => path.join(dir, name)) }))
}

export function fingerprint(files: readonly string[]) {
  const hash = createHash("sha256")
  for (const file of files) {
    hash.update(file)
    try {
      hash.update(readFileSync(file))
    } catch {
      hash.update("<absent>")
    }
  }
  return hash.digest("hex")
}

/** Start watching; `onChange` runs once per settled change of any input file's content. Returns a stop function. */
export function start(input: { directories: readonly string[]; project: readonly string[]; onChange: () => void }) {
  const list = targets(input.directories, input.project)
  const files = list.flatMap((t) => t.files)
  let last = fingerprint(files)
  let timer: ReturnType<typeof setTimeout> | undefined
  const settle = () => {
    timer = undefined
    const next = fingerprint(files)
    if (next === last) return
    last = next
    input.onChange()
  }
  const watchers: FSWatcher[] = []
  for (const t of list) {
    try {
      const w = watch(t.dir, { persistent: false }, (_event, name) => {
        if (name && !NAMES.includes(String(name))) return
        if (timer) clearTimeout(timer)
        timer = setTimeout(settle, QUIET_MS)
      })
      w.on("error", () => {})
      watchers.push(w)
    } catch {
      // A directory that cannot be watched keeps the old behaviour (restart picks the change up).
    }
  }
  return () => {
    if (timer) clearTimeout(timer)
    for (const w of watchers) w.close()
  }
}

export * as ConfigWatch from "./watch"
