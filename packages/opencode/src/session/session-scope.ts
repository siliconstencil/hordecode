import { Effect } from "effect"
import { realpathSync } from "node:fs"
import path from "node:path"
import type { Session } from "./session"
import type { SessionID } from "./schema"

// SX3: the SX1 server rule, lifted out of the HTTP handler so CLI surfaces can
// call the same comparison. MiMo 0.1.11 packages/opencode/src/session/session.ts:868-871
// compares the stored directory by exact equality; Hordecode rejects upstream
// opencode 9209c04370 (#24849) prefix widening. The key is the normalized
// realpath, so a symlinked spelling of one directory stays one directory.
export const normalizeDirectory = (directory: string) => {
  let resolved = path.resolve(directory)
  try {
    resolved = realpathSync.native(resolved)
  } catch {}
  const trimmed = resolved.length > 1 && resolved.endsWith(path.sep) ? resolved.slice(0, -1) : resolved
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed
}

export const sameDirectory = (a: string, b: string) => normalizeDirectory(a) === normalizeDirectory(b)

// SX3: a session is in scope when its own directory is the requested directory,
// or when its root ancestor's directory is (subagent/worktree children may run
// in their own cwd). The caller supplies the directory and the ancestor getter,
// so the HTTP guard and the CLI use one rule.
export const sessionInDirectory = Effect.fn("SessionScope.inDirectory")(function* (
  info: Session.Info,
  directory: string,
  get: (id: SessionID) => Effect.Effect<Session.Info | undefined>,
) {
  let current: Session.Info | undefined = info
  let depth = 0
  while (current && depth < 64) {
    if (sameDirectory(current.directory, directory)) return true
    if (!current.parentID) return false
    current = yield* get(current.parentID)
    depth++
  }
  return false
})

// SX3: delete by id used to remove any directory's row. Load, admit, then
// remove; a missing or foreign id returns false and changes nothing.
export const removeInDirectory = Effect.fn("SessionScope.removeInDirectory")(function* (
  svc: Pick<Session.Interface, "get" | "remove">,
  sessionID: SessionID,
  directory: string,
) {
  const info = yield* svc.get(sessionID).pipe(Effect.orElseSucceed(() => undefined))
  if (!info) return false
  const parent = (id: SessionID) => svc.get(id).pipe(Effect.orElseSucceed(() => undefined))
  if (!(yield* sessionInDirectory(info, directory, parent))) return false
  yield* svc.remove(sessionID).pipe(Effect.orElseSucceed(() => undefined))
  return true
})
