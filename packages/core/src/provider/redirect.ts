// Hordecode-own: a provider request never leaves the origin it was configured for. A redirect to another origin is
// refused before anything is sent there: neither the key (which may travel as `authorization`, `x-api-key`, `api-key`,
// `x-goog-api-key` or any configured header) nor the prompt body reaches the new origin. Same-origin redirects are
// followed with fetch semantics (307/308 keep method and body; 303, and 301/302 after POST, become GET).
// opencode 1.19.6 and MiMo 0.1.11 call plain fetch, which follows every redirect with the request unchanged.

const REDIRECT = new Set([301, 302, 303, 307, 308])
const LIMIT = 20

type Fetch = (input: any, init?: any) => Promise<Response>

export class CrossOriginRedirectError extends Error {
  constructor(
    readonly from: string,
    readonly to: string,
    readonly status: number,
  ) {
    super(
      `provider request refused: ${from} answered ${status} with a redirect to another origin ${to}; ` +
        `set the provider baseURL to the final endpoint if that origin is intended`,
    )
    this.name = "CrossOriginRedirectError"
  }
}

export function guardRedirects(fetchFn: Fetch): Fetch {
  return async (input, init) => {
    if (init?.redirect && init.redirect !== "follow") return fetchFn(input, init)
    const request = input instanceof Request ? input : undefined
    let url = new URL(request?.url ?? String(input))
    let method: string = init?.method ?? request?.method ?? "GET"
    const headers = new Headers(init?.headers ?? request?.headers)
    let body = init?.body ?? (request?.body ? await request.clone().arrayBuffer() : undefined)
    let response = await fetchFn(input, { ...init, redirect: "manual" })
    for (let hop = 0; REDIRECT.has(response.status); hop++) {
      const location = response.headers.get("location")
      if (!location) return response
      if (hop === LIMIT) throw new Error(`too many redirects from ${url.origin}`)
      const next = new URL(location, url)
      if (next.origin !== url.origin) {
        await response.body?.cancel()
        throw new CrossOriginRedirectError(url.origin, next.origin, response.status)
      }
      if (response.status === 303 || (method === "POST" && (response.status === 301 || response.status === 302))) {
        method = "GET"
        body = undefined
        headers.delete("content-type")
      }
      // A stream body was consumed by the first send and cannot be sent again.
      if (body instanceof ReadableStream) return response
      url = next
      await response.body?.cancel()
      response = await fetchFn(url.toString(), {
        ...init,
        method,
        headers: Object.fromEntries(headers),
        body,
        redirect: "manual",
      })
    }
    return response
  }
}
