import type { Route } from "./route"

/** The route HORDECODE_ROUTE asks for. Anything that is not a complete route starts on the home screen. */
export function startRoute(value = process.env.HORDECODE_ROUTE ?? process.env.OPENCODE_ROUTE): Route | undefined {
  if (!value) return undefined
  try {
    const route: unknown = JSON.parse(value)
    if (typeof route !== "object" || route === null || !("type" in route)) return undefined
    if (route.type === "home") return route as Route
    if (route.type === "session" && "sessionID" in route && typeof route.sessionID === "string") return route as Route
    if (route.type === "plugin" && "id" in route && typeof route.id === "string") return route as Route
  } catch {}
  return undefined
}
