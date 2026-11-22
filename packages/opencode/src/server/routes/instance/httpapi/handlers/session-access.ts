import { InstanceState } from "@/effect/instance-state"
import { Session } from "@/session/session"
import { sessionInDirectory } from "@/session/session-scope"
import { SessionID } from "@/session/schema"
import { Effect } from "effect"
import { HttpServerRequest } from "effect/unstable/http"
import { notFound } from "../errors"
import * as SessionError from "./session-errors"

export { normalizeDirectory, sameDirectory } from "@/session/session-scope"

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

// SX1: the by-id admission. SX3 moved the directory walk to
// @/session/session-scope so CLI callers reuse it. Everything out of scope is a
// bare 404 so the id leaks nothing.
export const inScope = Effect.fn("SessionAccess.inScope")(function* (info: Session.Info) {
  const session = yield* Session.Service
  const directory = yield* requestedDirectory
  return yield* sessionInDirectory(info, directory, (id) => session.get(id).pipe(Effect.orElseSucceed(() => undefined)))
})

// SX1: the single by-id guard. Every route that names a session calls this.
export const requireSession = Effect.fn("SessionAccess.requireSession")(function* (sessionID: SessionID) {
  const session = yield* Session.Service
  const info = yield* SessionError.mapStorageNotFound(session.get(sessionID))
  if (yield* inScope(info)) return info
  return yield* Effect.fail(notFound(`Session not found: ${sessionID}`))
})
