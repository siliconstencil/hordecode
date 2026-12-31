export * as RequestGuard from "./request-guard"

// FORK_ONLY. Transport gate for the TCP listener. Pattern from opencode 2.5.0
// packages/server/src/request-site.ts:15-24 (cross-site rejection by Origin through
// isAllowedRequestOrigin); Hordecode widens it to every mutating route, not only /api/*,
// requires a JSON body type, and checks Host on loopback binds against DNS rebinding.
import { type CorsOptions, isAllowedRequestOrigin } from "./cors"

export type Options = CorsOptions & {
  /** The hostname the listener is bound to. The Host check runs only for loopback binds. */
  readonly hostname?: string
  /** Extra Host names accepted on a loopback bind (config `server.hosts`, for reverse proxies). */
  readonly hosts?: ReadonlyArray<string>
}

export type Rejection = { readonly status: 403 | 415; readonly message: string }

type Headers = Readonly<Record<string, string | undefined>>

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"])
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"])

export function isLoopback(hostname: string | undefined) {
  return hostname !== undefined && LOOPBACK.has(hostname.toLowerCase())
}

/** Host header name without the port, lower case; IPv6 keeps its brackets. */
export function hostName(host: string) {
  const value = host.trim().toLowerCase()
  if (value.startsWith("[")) {
    const end = value.indexOf("]")
    return end === -1 ? value : value.slice(0, end + 1)
  }
  const colon = value.indexOf(":")
  return colon === -1 ? value : value.slice(0, colon)
}

export function allowedHost(host: string | undefined, options?: Options) {
  if (!isLoopback(options?.hostname)) return true
  if (!host) return false
  const name = hostName(host)
  if (LOOPBACK.has(name)) return true
  const bound = options!.hostname!.toLowerCase()
  if (name === bound || name === `[${bound}]`) return true
  // Exact names only, compared without the port; no wildcard.
  return options!.hosts?.some((extra) => hostName(extra) === name) ?? false
}

function hasBody(headers: Headers) {
  if (headers["transfer-encoding"]) return true
  const length = headers["content-length"]
  return length !== undefined && length.trim() !== "" && length.trim() !== "0"
}

function isJson(contentType: string | undefined) {
  if (!contentType) return false
  const type = contentType.split(";", 1)[0]!.trim().toLowerCase()
  return type === "application/json" || (type.startsWith("application/") && type.endsWith("+json"))
}

/**
 * Why the request must not reach a route, or undefined to let it through.
 * - Host: on a loopback bind only loopback names, the configured hostname or a listed `hosts` name (DNS
 *   rebinding). A proxied browser then passes the Origin check too, because its Origin and Host match.
 * - Origin: a mutating request from a browser must come from an allowed origin. Clients that send no
 *   Origin (CLI, TUI, SDK, desktop main process) pass, as in isAllowedRequestOrigin. "null" is rejected.
 * - Content-Type: a mutating request with a body must declare JSON. Browsers send a typeless or
 *   text/plain body cross-origin without a CORS preflight; JSON forces the preflight.
 */
export function check(method: string, headers: Headers, options?: Options): Rejection | undefined {
  if (!allowedHost(headers.host, options)) return { status: 403, message: "Host not allowed" }
  if (SAFE_METHODS.has(method.toUpperCase())) return undefined
  const origin = headers.origin
  if (origin !== undefined && (origin === "null" || !isAllowedRequestOrigin(origin, headers.host, options)))
    return { status: 403, message: "Origin not allowed" }
  if (hasBody(headers) && !isJson(headers["content-type"]))
    return { status: 415, message: "Content-Type must be application/json" }
  return undefined
}
