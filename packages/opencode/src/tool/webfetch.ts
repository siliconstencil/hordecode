import { Effect, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http"
import { Parser } from "htmlparser2"
import * as Tool from "./tool"
import TurndownService from "turndown"
import DESCRIPTION from "./webfetch.txt"
import { isImageAttachment } from "@opencode-ai/core/util/media"
import { inspectUrl } from "@opencode-ai/core/util/ssrf"
import { collectBoundedResponseBody } from "@opencode-ai/core/tool/http-body"

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024 // 5MB
const DEFAULT_TIMEOUT = 30 * 1000 // 30 seconds
const MAX_TIMEOUT = 120 * 1000 // 2 minutes
const MAX_REDIRECTS = 5

export const Parameters = Schema.Struct({
  url: Schema.String.annotate({ description: "The URL to fetch content from" }),
  format: Schema.Literals(["text", "markdown", "html"])
    .annotate({
      description: "The format to return the content in (text, markdown, or html). Defaults to markdown.",
      default: "markdown",
    })
    .pipe(Schema.withDecodingDefault(Effect.succeed("markdown" as const))),
  timeout: Schema.optional(Schema.Number).annotate({ description: "Optional timeout in seconds (max 120)" }),
})

export const WebFetchTool = Tool.define(
  "webfetch",
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          if (!params.url.startsWith("http://") && !params.url.startsWith("https://")) {
            throw new Error("URL must start with http:// or https://")
          }

          // The address is shown in the question and kept in the session, so a password in it would be stored in clear text.
          const { username, password } = new URL(params.url)
          if (username || password) throw new Error("URL must not contain a user name or password")

          // Blocked destinations fail here; a local one is asked about below, and again per redirect hop.
          const first = yield* Effect.promise(() => inspectUrl(params.url))
          const allowed = new Set<string>()
          const askLocal = Effect.fn("WebFetchTool.askLocal")(function* (url: string, check: typeof first) {
            const target = check.local?.target
            if (!target || allowed.has(target)) return
            yield* ctx.ask({
              permission: "webfetch_local",
              patterns: [target],
              always: [target],
              metadata: { url, address: target },
            })
            allowed.add(target)
          })

          yield* ctx.ask({
            permission: "webfetch",
            patterns: [params.url],
            always: ["*"],
            metadata: {
              url: params.url,
              format: params.format,
              timeout: params.timeout,
            },
          })

          yield* askLocal(params.url, first)

          const timeout = Math.min((params.timeout ?? DEFAULT_TIMEOUT / 1000) * 1000, MAX_TIMEOUT)

          // Build Accept header based on requested format with q parameters for fallbacks
          let acceptHeader = "*/*"
          switch (params.format) {
            case "markdown":
              acceptHeader = "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1"
              break
            case "text":
              acceptHeader = "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1"
              break
            case "html":
              acceptHeader =
                "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1"
              break
            default:
              acceptHeader =
                "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8"
          }
          const headers = {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
            Accept: acceptHeader,
            "Accept-Language": "en-US,en;q=0.9",
          }

          // Hordecode R10: redirects are followed by hand (fetch redirect "manual") so every hop is checked by
          // assertSafeUrl BEFORE it is requested, and the body is read as a stream with the size cap enforced
          // per chunk. Departs from upstream opencode 1.19.6 tool/webfetch.ts:80-110 (fetch follows redirects,
          // final URL checked after the fact, whole body buffered before the size check).
          const fetchOnce = (url: string) =>
            http.execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers))).pipe(
              Effect.flatMap((res) =>
                res.status === 403 && res.headers["cf-mitigated"] === "challenge"
                  ? // Retry with honest UA if blocked by Cloudflare bot detection (TLS fingerprint mismatch).
                    // FORK_DELTA: upstream opencode 1.19.6 packages/opencode/src/tool/webfetch.ts:88
                    // uses the same honest fallback with the product name.
                    http.execute(
                      HttpClientRequest.get(url).pipe(
                        HttpClientRequest.setHeaders({ ...headers, "User-Agent": "hordecode" }),
                      ),
                    )
                  : Effect.succeed(res),
              ),
              Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            )

          // The timeout counts request time only: a permission ask between hops waits for a human.
          let budget = timeout
          const response = yield* Effect.gen(function* () {
            let current = params.url
            for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
              const started = Date.now()
              const res = yield* fetchOnce(current).pipe(
                Effect.timeoutOrElse({
                  duration: Math.max(budget, 1),
                  orElse: () => Effect.die(new Error("Request timed out")),
                }),
              )
              budget -= Date.now() - started
              const location = res.status >= 300 && res.status < 400 ? res.headers["location"] : undefined
              if (!location) {
                if (res.status < 200 || res.status >= 300)
                  throw new Error(`Request failed with status code: ${res.status}`)
                // A client that followed a redirect on its own still lands on a checked URL.
                const landed = (res as unknown as { source?: Response }).source?.url
                // It has already been requested, so a local one must be allowed to return its body.
                if (landed && landed !== current)
                  yield* askLocal(landed, yield* Effect.promise(() => inspectUrl(landed)))
                return res
              }
              const next = new URL(location, current).toString()
              if (!next.startsWith("http://") && !next.startsWith("https://"))
                throw new Error("Redirect to a non-http URL")
              yield* askLocal(next, yield* Effect.promise(() => inspectUrl(next)))
              current = next
            }
            throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`)
          })

          const arrayBuffer = yield* collectBoundedResponseBody(
            response,
            MAX_RESPONSE_SIZE,
            () => new Error("Response too large (exceeds 5MB limit)"),
          ).pipe(Effect.orDie)

          const contentType = response.headers["content-type"] || ""
          const mime = contentType.split(";")[0]?.trim().toLowerCase() || ""
          const title = `${params.url} (${contentType})`

          if (isImageAttachment(mime)) {
            const base64Content = Buffer.from(arrayBuffer).toString("base64")
            return {
              title,
              output: "Image fetched successfully",
              metadata: {},
              attachments: [
                {
                  type: "file" as const,
                  mime,
                  url: `data:${mime};base64,${base64Content}`,
                },
              ],
            }
          }

          const content = new TextDecoder().decode(arrayBuffer)

          // Handle content based on requested format and actual content type
          switch (params.format) {
            case "markdown":
              if (contentType.includes("text/html")) {
                const markdown = convertHTMLToMarkdown(content)
                return {
                  output: markdown,
                  title,
                  metadata: {},
                }
              }
              return { output: content, title, metadata: {} }

            case "text":
              if (contentType.includes("text/html")) {
                return { output: extractTextFromHTML(content), title, metadata: {} }
              }
              return { output: content, title, metadata: {} }

            case "html":
              return { output: content, title, metadata: {} }

            default:
              return { output: content, title, metadata: {} }
          }
        }).pipe(Effect.orDie),
    }
  }),
)

function extractTextFromHTML(html: string) {
  let text = ""
  let skipDepth = 0

  const parser = new Parser({
    onopentag(name) {
      if (skipDepth > 0 || ["script", "style", "noscript", "iframe", "object", "embed"].includes(name)) {
        skipDepth++
      }
    },
    ontext(input) {
      if (skipDepth === 0) text += input
    },
    onclosetag() {
      if (skipDepth > 0) skipDepth--
    },
  })

  parser.write(html)
  parser.end()

  return text.trim()
}

function convertHTMLToMarkdown(html: string): string {
  const turndownService = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
  })
  turndownService.remove(["script", "style", "meta", "link"])
  return turndownService.turndown(html)
}
