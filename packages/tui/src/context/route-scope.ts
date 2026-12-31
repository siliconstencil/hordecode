// session-scoped notice routing for TUI toasts.
import type { Route } from "./route"

export function routeAllowsSessionNotice(route: Route, sessionID?: string) {
  if (!sessionID) return true
  return route.type === "session" && route.sessionID === sessionID
}
