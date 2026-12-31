import { Clock, Effect, Schema } from "effect"
import { HttpClient, HttpClientError } from "effect/unstable/http"
import * as Tool from "./tool"
import * as McpWebSearch from "./mcp-websearch"
import DESCRIPTION from "./websearch.txt"
import { checksum } from "@opencode-ai/core/util/encode"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { RuntimeFlags } from "@/effect/runtime-flags"

export const Parameters = Schema.Struct({
  query: Schema.String.annotate({ description: "Websearch query" }),
  numResults: Schema.optional(Schema.Number).annotate({
    description: "Number of search results to return (default: 8)",
  }),
  livecrawl: Schema.optional(Schema.Literals(["fallback", "preferred"])).annotate({
    description:
      "Live crawl mode - 'fallback': use live crawling as backup if cached content unavailable, 'preferred': prioritize live crawling (default: 'fallback')",
  }),
  type: Schema.optional(Schema.Literals(["auto", "fast", "deep"])).annotate({
    description: "Search type - 'auto': balanced search (default), 'fast': quick results, 'deep': comprehensive search",
  }),
  contextMaxCharacters: Schema.optional(Schema.Number).annotate({
    description: "Maximum characters for context string optimized for LLMs (default: 10000)",
  }),
})

const WebSearchProviderSchema = Schema.Literals(["exa", "parallel"])
export type WebSearchProvider = Schema.Schema.Type<typeof WebSearchProviderSchema>

export function selectWebSearchProvider(sessionID: string, flags = { exa: false, parallel: false }): WebSearchProvider {
  const override = process.env.HORDECODE_WEBSEARCH_PROVIDER ?? process.env.OPENCODE_WEBSEARCH_PROVIDER
  if (override === "exa" || override === "parallel") return override
  if (flags.parallel) return "parallel"
  if (flags.exa) return "exa"

  return Number.parseInt(checksum(sessionID) ?? "0", 36) % 2 === 0 ? "exa" : "parallel"
}

export function webSearchProviderLabel(provider: unknown) {
  if (provider === "parallel") return "Parallel Web Search"
  if (provider === "exa") return "Exa Web Search"
  return "Web Search"
}

export function webSearchModelName(extra: Tool.Context["extra"]) {
  const model = extra?.model
  if (!model || typeof model !== "object") return undefined
  const api = "api" in model && model.api && typeof model.api === "object" ? model.api : undefined
  const apiID = api && "id" in api && typeof api.id === "string" ? api.id : undefined
  const id = "id" in model && typeof model.id === "string" ? model.id : undefined
  return (apiID ?? id)?.slice(0, 100)
}

function parallelAuthHeaders() {
  // FORK_DELTA: upstream opencode 1.19.6 packages/opencode/src/tool/websearch.ts:55 sends opencode/<v>.
  const headers = { "User-Agent": `hordecode/${InstallationVersion}` }
  if (!process.env.PARALLEL_API_KEY) return headers
  return { ...headers, Authorization: `Bearer ${process.env.PARALLEL_API_KEY}` }
}

function callProvider(
  http: HttpClient.HttpClient,
  provider: WebSearchProvider,
  params: Schema.Schema.Type<typeof Parameters>,
  ctx: Tool.Context,
) {
  if (provider === "parallel") {
    return McpWebSearch.call(
      http,
      McpWebSearch.PARALLEL_URL,
      "web_search",
      McpWebSearch.ParallelSearchArgs,
      {
        objective: params.query,
        search_queries: [params.query],
        session_id: ctx.sessionID,
        model_name: webSearchModelName(ctx.extra),
      },
      "25 seconds",
      parallelAuthHeaders(),
    )
  }

  return McpWebSearch.call(
    http,
    McpWebSearch.EXA_URL,
    "web_search_exa",
    McpWebSearch.SearchArgs,
    {
      query: params.query,
      type: params.type || "auto",
      numResults: params.numResults || 8,
      livecrawl: params.livecrawl || "fallback",
      contextMaxCharacters: params.contextMaxCharacters,
    },
    "25 seconds",
  )
}

// Hordecode failover path adapts opencode 2.2.5 packages/core/src/websearch.ts:93-228
// cooldown map and Retry-After parsing; extends cooldown to HTTP 5xx and JSON-RPC server errors.
const DEFAULT_COOLDOWN_MS = 60_000

function retryAfterMs(value: string | undefined, now: number) {
  if (!value?.trim()) return DEFAULT_COOLDOWN_MS
  const seconds = Number(value.trim())
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const date = Date.parse(value)
  if (Number.isFinite(date)) return Math.max(0, date - now)
  return DEFAULT_COOLDOWN_MS
}

function formatWait(ms: number) {
  return `${Math.max(1, Math.ceil(ms / 1000))}s`
}

export const WebSearchTool = Tool.define(
  "websearch",
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const flags = yield* RuntimeFlags.Service
    const cooldowns = new Map<WebSearchProvider, { until: number; reason: string }>()
    const cooldownFor = (provider: WebSearchProvider, now: number) => {
      const entry = cooldowns.get(provider)
      if (!entry) return undefined
      if (entry.until <= now) {
        cooldowns.delete(provider)
        return undefined
      }
      return entry
    }

    return {
      get description() {
        return DESCRIPTION.replace("{{year}}", new Date().getFullYear().toString())
      },
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          // Hordecode failover path avoids cooling web search providers and reports waits to the agent.
          const override = process.env.HORDECODE_WEBSEARCH_PROVIDER ?? process.env.OPENCODE_WEBSEARCH_PROVIDER
          const explicit = override === "exa" || override === "parallel" || flags.enableExa || flags.enableParallel
          const preferred = selectWebSearchProvider(ctx.sessionID, {
            exa: flags.enableExa,
            parallel: flags.enableParallel,
          })
          const alternate = preferred === "exa" ? "parallel" : "exa"
          const now = yield* Clock.currentTimeMillis
          const preferredCooldown = cooldownFor(preferred, now)
          if (preferredCooldown) {
            if (explicit) {
              return yield* Effect.fail(
                new Error(
                  `${webSearchProviderLabel(preferred)} is cooling down after ${preferredCooldown.reason}; retry in ${formatWait(preferredCooldown.until - now)}.`,
                ),
              )
            }
            const alternateCooldown = cooldownFor(alternate, now)
            if (alternateCooldown) {
              const earliest =
                preferredCooldown.until <= alternateCooldown.until
                  ? { provider: preferred, cooldown: preferredCooldown }
                  : { provider: alternate, cooldown: alternateCooldown }
              return yield* Effect.fail(
                new Error(
                  `All web search providers are cooling down; ${webSearchProviderLabel(earliest.provider)} can retry in ${formatWait(earliest.cooldown.until - now)} (${earliest.cooldown.reason}).`,
                ),
              )
            }
          }
          const provider = preferredCooldown ? alternate : preferred
          const title = webSearchProviderLabel(provider)
          yield* ctx.metadata({ title: `${title} "${params.query}"`, metadata: { provider } })

          yield* ctx.ask({
            permission: "websearch",
            patterns: [params.query],
            always: ["*"],
            metadata: {
              query: params.query,
              numResults: params.numResults,
              livecrawl: params.livecrawl,
              type: params.type,
              contextMaxCharacters: params.contextMaxCharacters,
              provider,
            },
          })

          const result = yield* callProvider(http, provider, params, ctx).pipe(
            Effect.catch((error) =>
              Effect.gen(function* () {
                const failedAt = yield* Clock.currentTimeMillis
                if (error instanceof McpWebSearch.WebSearchServerError) {
                  cooldowns.set(provider, { until: failedAt + DEFAULT_COOLDOWN_MS, reason: "server error" })
                  return yield* Effect.fail(
                    new Error(
                      `${title} reported a server error; cooling down for ${formatWait(DEFAULT_COOLDOWN_MS)}. ${error.message}`,
                    ),
                  )
                }
                if (HttpClientError.isHttpClientError(error)) {
                  const response = error.response
                  const status = response?.status
                  if (status === 429 || (status !== undefined && status >= 500 && status < 600)) {
                    const wait = retryAfterMs(response?.headers["retry-after"], failedAt)
                    cooldowns.set(provider, { until: failedAt + wait, reason: `HTTP ${status}` })
                    const summary = status === 429 ? `${title} rate limited (HTTP 429)` : `${title} failed (HTTP ${status})`
                    return yield* Effect.fail(
                      new Error(
                        `${summary}; cooling down for ${formatWait(wait)}. Retry after the cooldown or use another provider.`,
                      ),
                    )
                  }
                }
                return yield* Effect.fail(error)
              }),
            ),
          )

          return {
            output: result ?? "No search results found. Please try a different query.",
            title: `${title}: ${params.query}`,
            metadata: { provider },
          }
        }).pipe(Effect.orDie),
    }
  }),
)
