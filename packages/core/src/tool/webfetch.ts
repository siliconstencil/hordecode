export * as WebFetchTool from "./webfetch"

import { ToolFailure } from "@opencode-ai/llm"
import { Duration, Effect, Layer, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { Parser } from "htmlparser2"
import TurndownService from "turndown"
import { makeLocationNode } from "../effect/app-node"
import { LayerNodePlatform } from "../effect/app-node-platform"
import { PermissionV2 } from "../permission"
import { isImageAttachment } from "../util/media"
import { inspectUrl, type UrlCheck } from "../util/ssrf"
import { collectBoundedResponseBody } from "./http-body"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "webfetch"
export const MAX_RESPONSE_BYTES = 5 * 1024 * 1024
export const DEFAULT_TIMEOUT_SECONDS = 30
export const MAX_TIMEOUT_SECONDS = 120

export const description = `Fetch content from an HTTP or HTTPS URL and return it as text, markdown, or HTML. Markdown is the default.

Use a more targeted tool when one is available. This tool is read-only. Large text results may be replaced with a preview while the complete output is retained in managed storage.`

const Timeout = Schema.Number.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(MAX_TIMEOUT_SECONDS))

export const Input = Schema.Struct({
  url: Schema.String.annotate({ description: "The HTTP or HTTPS URL to fetch content from" }),
  format: Schema.Literals(["text", "markdown", "html"])
    .annotate({ description: "The format to return the content in. Defaults to markdown." })
    .pipe(Schema.withDecodingDefault(Effect.succeed("markdown" as const))),
  timeout: Timeout.pipe(Schema.optional).annotate({
    description: `Optional timeout in seconds (maximum: ${MAX_TIMEOUT_SECONDS})`,
  }),
})

const Output = Schema.Struct({
  url: Schema.String,
  contentType: Schema.String,
  format: Input.fields.format,
  output: Schema.String,
  imageBase64: Schema.optional(Schema.String),
})
type ModelOutput = typeof Output.Type

type Format = (typeof Input.Type)["format"]

const acceptHeader = (format: Format) => {
  switch (format) {
    case "markdown":
      return "text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1"
    case "text":
      return "text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1"
    case "html":
      return "text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1"
  }
  return "*/*"
}

const headers = (format: Format, userAgent: string) => ({
  "User-Agent": userAgent,
  Accept: acceptHeader(format),
  "Accept-Language": "en-US,en;q=0.9",
})

const browserUserAgent =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36"

const isCloudflareChallenge = (error: unknown) => {
  if (!error || typeof error !== "object" || !("reason" in error)) return false
  const reason = error.reason
  if (
    !reason ||
    typeof reason !== "object" ||
    !("_tag" in reason) ||
    reason._tag !== "StatusCodeError" ||
    !("response" in reason)
  )
    return false
  const response = reason.response as HttpClientResponse.HttpClientResponse
  return response.status === 403 && response.headers["cf-mitigated"] === "challenge"
}

const request = (url: string, format: Format, userAgent = browserUserAgent) =>
  HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers(format, userAgent)))

const assertHttpUrl = (url: URL) => {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("URL must use http:// or https://")
}

const execute = (http: HttpClient.HttpClient, url: string, format: Format, userAgent = browserUserAgent) =>
  http
    .execute(request(url, format, userAgent))
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
    )

const MAX_REDIRECTS = 5

// Hordecode R10 (V2 copy, matches opencode/src/tool/webfetch.ts): redirects are followed by hand so every hop is
// checked BEFORE it is requested; `allow` asks for a local hop. Departs from upstream opencode 1.19.6
// core/src/tool/webfetch.ts (fetch follows redirects; final URL checked after the request). The timeout counts
// request and body time only, not a permission wait.
const executeChecked = <E, R>(
  http: HttpClient.HttpClient,
  url: string,
  format: Format,
  budget: { ms: number },
  allow: (url: string, check: UrlCheck) => Effect.Effect<void, E, R>,
) =>
  Effect.gen(function* () {
    let current = url
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = yield* timed(
        budget,
        execute(http, current, format).pipe(
          Effect.catchIf(isCloudflareChallenge, () => execute(http, current, format, "hordecode")),
          // filterStatusOk fails on 3xx; keep the response so the hop can be checked.
          Effect.catchIf(
            (error: unknown) => redirectOf(error) !== undefined,
            (error) => Effect.succeed(redirectOf(error)!),
          ),
        ),
      )
      const location = response.status >= 300 && response.status < 400 ? response.headers["location"] : undefined
      if (!location) {
        const landed = (response as unknown as { url?: string }).url
        if (landed && landed !== current) yield* allow(landed, yield* Effect.tryPromise(() => inspectUrl(landed)))
        return response
      }
      const next = new URL(location, current).toString()
      if (!next.startsWith("http://") && !next.startsWith("https://"))
        return yield* Effect.fail(new Error("Redirect to a non-http URL"))
      yield* allow(next, yield* Effect.tryPromise(() => inspectUrl(next)))
      current = next
    }
    return yield* Effect.fail(new Error(`Too many redirects (more than ${MAX_REDIRECTS})`))
  })

const timed = <A, E, R>(budget: { ms: number }, effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const started = Date.now()
    return effect.pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(Math.max(budget.ms, 1)),
        orElse: () => Effect.fail(new Error("Request timed out")),
      }),
      Effect.ensuring(Effect.sync(() => void (budget.ms -= Date.now() - started))),
    )
  })

const redirectOf = (error: unknown): HttpClientResponse.HttpClientResponse | undefined => {
  if (!error || typeof error !== "object" || !("reason" in error)) return undefined
  const reason = (error as { reason: unknown }).reason as { _tag?: string; response?: HttpClientResponse.HttpClientResponse }
  if (reason?._tag !== "StatusCodeError" || !reason.response) return undefined
  return reason.response.status >= 300 && reason.response.status < 400 ? reason.response : undefined
}

const collectBody = (response: HttpClientResponse.HttpClientResponse) =>
  collectBoundedResponseBody(
    response,
    MAX_RESPONSE_BYTES,
    () => new Error(`Response too large (exceeds ${MAX_RESPONSE_BYTES} byte limit)`),
  )

const mimeFrom = (contentType: string) => contentType.split(";", 1)[0]?.trim().toLowerCase() ?? ""
const isTextualMime = (mime: string) =>
  !mime ||
  mime.startsWith("text/") ||
  mime === "application/json" ||
  mime.endsWith("+json") ||
  mime === "application/xml" ||
  mime.endsWith("+xml") ||
  mime === "application/javascript" ||
  mime === "application/x-javascript"
const convert = (content: string, contentType: string, format: Format) => {
  if (!contentType.includes("text/html")) return content
  if (format === "markdown") return convertHTMLToMarkdown(content)
  if (format === "text") return extractTextFromHTML(content)
  return content
}

const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const http = yield* HttpClient.HttpClient
    const permission = yield* PermissionV2.Service

    yield* tools
      .register({
        [name]: Tool.make({
          description,
          input: Input,
          output: Output,
          toModelOutput: ({ output }) => {
            if (output.imageBase64) {
              const mime = mimeFrom(output.contentType)
              return [
                {
                  type: "file" as const,
                  data: output.imageBase64,
                  mime,
                  name: new URL(output.url).pathname.split("/").pop() || "image",
                },
              ]
            }
            return [{ type: "text", text: output.output }]
          },
          execute: (input, context) =>
            Effect.gen(function* () {
              yield* Effect.try({
                try: () => assertHttpUrl(new URL(input.url)),
                catch: (error) => error,
              })

              const first = yield* Effect.promise(() => inspectUrl(input.url))
              const allowed = new Set<string>()
              const source = { type: "tool" as const, messageID: context.assistantMessageID, callID: context.toolCallID }
              const askLocal = (url: string, check: UrlCheck) =>
                Effect.gen(function* () {
                  const target = check.local?.target
                  if (!target || allowed.has(target)) return
                  yield* permission.assert({
                    action: "webfetch_local",
                    resources: [target],
                    save: [target],
                    metadata: { url, address: target },
                    sessionID: context.sessionID,
                    agent: context.agent,
                    source,
                  })
                  allowed.add(target)
                })

              yield* permission.assert({
                action: name,
                resources: [input.url],
                save: ["*"],
                metadata: input,
                sessionID: context.sessionID,
                agent: context.agent,
                source,
              })
              yield* askLocal(input.url, first)

              const budget = { ms: (input.timeout ?? DEFAULT_TIMEOUT_SECONDS) * 1000 }
              const { body, contentType } = yield* Effect.gen(function* () {
                // FORK_DELTA: upstream opencode 1.19.6 packages/core/src/tool/webfetch.ts:150 uses "opencode" as the honest
                // fallback UA (see executeChecked).
                const response = yield* executeChecked(http, input.url, input.format, budget, askLocal)
                const contentType = response.headers["content-type"] || ""
                const mime = mimeFrom(contentType)
                if (!isTextualMime(mime) && !isImageAttachment(mime))
                  return yield* Effect.fail(new Error(`Unsupported fetched file content type: ${mime}`))
                return { body: yield* timed(budget, collectBody(response)), contentType }
              })
              const content = new TextDecoder().decode(body)
              const mime = mimeFrom(contentType)
              if (isImageAttachment(mime)) {
                const imageBase64 = Buffer.from(body).toString("base64")
                return {
                  url: input.url,
                  contentType,
                  format: input.format,
                  output: "Image fetched successfully",
                  imageBase64,
                }
              }
              const output = yield* Effect.try({
                try: () => convert(content, contentType, input.format),
                catch: (error) => error,
              })
              return {
                url: input.url,
                contentType,
                format: input.format,
                output,
              }
            }).pipe(Effect.mapError(() => new ToolFailure({ message: `Unable to fetch ${input.url}` }))),
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/webfetch",
  layer,
  deps: [ToolRegistry.node, PermissionV2.node, LayerNodePlatform.httpClient],
})

export function extractTextFromHTML(html: string) {
  let text = ""
  let skipDepth = 0
  const parser = new Parser({
    onopentag(name) {
      if (skipDepth > 0 || ["script", "style", "noscript", "iframe", "object", "embed"].includes(name)) skipDepth++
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

export function convertHTMLToMarkdown(html: string) {
  const turndown = new TurndownService({
    headingStyle: "atx",
    hr: "---",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "*",
  })
  turndown.remove(["script", "style", "meta", "link"])
  return turndown.turndown(html)
}
