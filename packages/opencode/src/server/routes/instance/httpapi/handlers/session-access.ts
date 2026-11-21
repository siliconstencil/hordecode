import { InstanceState } from "@/effect/instance-state"
import { Session } from "@/session/session"
import { SessionID } from "@/session/schema"
import { Effect, Option } from "effect"
import { HttpServerRequest } from "effect/unstable/http"
import { realpathSync } from "node:fs"
import path from "node:path"
import { notFound } from "../errors"
import * as SessionError from "./session-errors"

// SX1: one directory comparison for every session route. Trailing separators and
// Windows casing are normalized; mimocode-v0.1.11 session.ts:868-871 compares the
// stored `SessionTable.directory` by exact equality, and Hordecode rejects the
// upstream opencode 9209c04370 (#24849) prefix widening. The isolation key is the
// normalized realpath, so a symlinked spelling of the same directory is one directory.
export const normalizeDirectory = (directory: string) => {
  let resolved = path.resolve(directory)
  try {
    resolved = realpathSync.native(resolved)
  } catch {}
  const trimmed = resolved.length > 1 && resolved.endsWith(path.sep) ? resolved.slice(0, -1) : resolved
  return process.platform === "win32" ? trimmed.toLowerCase() : trimmed
}

export const sameDirectory = (a: string, b: string) => normalizeDirectory(a) === normalizeDirectory(b)

// SX1: the caller's directory is the header/query it addressed, not the routed
// instance directory. WorkspaceRoutingMiddleware re-targets a by-id request to
// the session's own directory, so the guard must read the original address.
// An explicit `workspace` selects that instance on purpose, so it follows the route.
export const requestedDirectory = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest
  const url = new URL(request.url, "http://localhost")
  if (url.searchParams.get("workspace")) return yield* InstanceState.directory
  const header = request.headers["x-opencode-directory"]
  if (!url.searchParams.get("directory") && header) {
    // SDK clients URL-encode this header; InstanceContextMiddleware decodes it.
    try {
      return decodeURIComponent(header)
    } catch {
      return header
    }
  }
  return url.searchParams.get("directory") || process.cwd()
})

// SX1: a session is in scope when its own directory is the requested directory,
// or when its root ancestor's directory is (subagent/worktree children may run
// in their own cwd). Everything else is a bare 404 so the id leaks nothing.
export const inScope = Effect.fn("SessionAccess.inScope")(function* (info: Session.Info) {
  const session = yield* Session.Service
  const directory = yield* requestedDirectory
  let current: Session.Info | undefined = info
  let depth = 0
  while (current && depth < 64) {
    if (sameDirectory(current.directory, directory)) return true
    if (!current.parentID) return false
    const parent: Option.Option<Session.Info> = yield* session.get(current.parentID).pipe(Effect.option)
    if (Option.isNone(parent)) return false
    current = parent.value
    depth++
  }
  return false
})

// SX1: the single by-id guard. Every route that names a session calls this.
export const requireSession = Effect.fn("SessionAccess.requireSession")(function* (sessionID: SessionID) {
  const session = yield* Session.Service
  const info = yield* SessionError.mapStorageNotFound(session.get(sessionID))
  if (yield* inScope(info)) return info
  return yield* Effect.fail(notFound(`Session not found: ${sessionID}`))
})
