// Advisor model chain: error classification and the per-session skip memory.
// Pattern from omp: per-role retry fallback chains (repos/omp-e0996aad packages/coding-agent/src/session/
// retry-fallback-chains.ts, primary then chain). Not ported: omp's cool-down timers; a model that failed for a
// permanent cause stays skipped for the session instead (no hidden re-trying).

export interface Classified {
  // Permanent: the model cannot work for this session (credit gone, key refused, model missing).
  permanent: boolean
  // Short, safe to show: never carries keys, headers or request bodies.
  reason: string
}

const REASON_LIMIT = 80

const QUOTA = /insufficient[\s_-]*(quota|credit|balance|funds)|exceeded your current quota|quota[\s_-]*exceeded|out of credits?|billing|payment required|\b402\b/i
const AUTH = /\b40[13]\b|unauthori[sz]ed|forbidden|invalid[\s_-]*api[\s_-]*key|api key (is )?(missing|invalid)|authentication/i
const NOT_FOUND = /\b404\b|model[^.]{0,40}(not found|does not exist|not available)|no such model/i
const TIMEOUT = /timed? ?out|timeout/i

// Keeps the first line, drops anything that looks like a bearer token or key, and bounds the length.
function safe(text: string) {
  const line = text.split("\n")[0] ?? ""
  return line
    .replace(/(bearer\s+)\S+/gi, "$1[redacted]")
    .replace(/\b(sk|key|tok)[-_][A-Za-z0-9_-]{6,}/gi, "[redacted]")
    .trim()
    .slice(0, REASON_LIMIT)
}

function httpStatus(reason: object) {
  return (reason as { http?: { response?: { status?: number } } }).http?.response?.status
}

// Classifies what the LLM layer surfaces for a failed advisor call. Two shapes reach here: an LLMError
// (packages/llm/src/schema/errors.ts, built by route/executor.ts:225-275 from the HTTP status) and a plain
// Error from a provider-error event (message only). Anything not recognised is transient: the chain moves on
// for this trigger and the next trigger tries the model again.
export function classifyError(error: unknown): Classified {
  const tag = (error as { _tag?: unknown } | null)?._tag
  if (tag === "TimeoutError") return { permanent: false, reason: "timed out" }
  const reason = (error as { reason?: { _tag?: string; kind?: string } } | null)?.reason
  if (reason && typeof reason._tag === "string") {
    switch (reason._tag) {
      case "QuotaExceeded": // executor.ts:242-247 (429 with an insufficient_quota body)
        return { permanent: true, reason: "quota or credit exhausted" }
      case "Authentication": // executor.ts:236-241 (401, 403)
        return { permanent: true, reason: "not authorized (401/403)" }
      case "NoRoute": // no route for the provider/model pair
        return { permanent: true, reason: "model not available" }
      case "InvalidRequest": // executor.ts:253-263 (400, 404, 409, 413, 422): only 404 is permanent
        return httpStatus(reason) === 404
          ? { permanent: true, reason: "model not found (404)" }
          : { permanent: false, reason: "request rejected" }
      case "RateLimit": // executor.ts:248-253 (429 without a quota body)
        return { permanent: false, reason: "rate limited" }
      case "ProviderInternal": // executor.ts:266-273 (5xx, 529)
        return { permanent: false, reason: "provider error" }
      case "Transport":
        return { permanent: false, reason: "network error" }
      case "ContentPolicy":
        return { permanent: false, reason: "content policy" }
      default:
        return { permanent: false, reason: "provider error" }
    }
  }
  const message =
    error instanceof Error && typeof error.message === "string"
      ? error.message
      : typeof error === "string"
        ? error
        : ""
  if (QUOTA.test(message)) return { permanent: true, reason: "quota or credit exhausted" }
  if (AUTH.test(message)) return { permanent: true, reason: "not authorized (401/403)" }
  if (NOT_FOUND.test(message)) return { permanent: true, reason: "model not found (404)" }
  if (TIMEOUT.test(message)) return { permanent: false, reason: "timed out" }
  return { permanent: false, reason: safe(message) || "provider error" }
}

export interface Skipped {
  model: string
  reason: string
}

// Per session, in memory (lives in the advisor session state, evicted with it).
export interface ChainState {
  skipped: Map<string, string>
  // True when the most recent review was served by a step other than the first.
  backup: boolean
}

export const newChainState = (): ChainState => ({ skipped: new Map(), backup: false })

export const skippedList = (state: ChainState): Skipped[] =>
  [...state.skipped].map(([model, reason]) => ({ model, reason }))
