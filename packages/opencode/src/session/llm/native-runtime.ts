import type { Auth } from "@/auth"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { errorMessage } from "@/util/error"
import { isRecord } from "@/util/record"
import { asSchema, type ModelMessage, type Tool } from "ai"
import { Cause, Effect, FiberSet, Queue } from "effect"
import * as Stream from "effect/Stream"
import { FetchHttpClient } from "effect/unstable/http"
import {
  LLMRequest,
  Tool as NativeTool,
  ToolFailure,
  ToolRuntime,
  toDefinitions,
  type JsonSchema,
  type LLMEvent,
} from "@opencode-ai/llm"
import { ProviderError } from "@/provider/error"
import type { LLMClientShape } from "@opencode-ai/llm/route"
import { LLMNative } from "./native-request"

export type RuntimeStatus =
  | { readonly type: "supported"; readonly apiKey: string; readonly baseURL?: string }
  | { readonly type: "unsupported"; readonly reason: string }
export type StreamResult =
  | { readonly type: "supported"; readonly stream: Stream.Stream<LLMEvent, unknown> }
  | { readonly type: "unsupported"; readonly reason: string }

type ToolCall = Extract<LLMEvent, { type: "tool-call" }>
// Parts that prove the provider moved past the previous tool call.
const BLOCK_START: ReadonlySet<LLMEvent["type"]> = new Set(["text-start", "reasoning-start", "tool-input-start"])

type StreamInput = {
  readonly model: Provider.Model
  readonly provider: Provider.Info
  readonly auth: Auth.Info | undefined
  readonly llmClient: LLMClientShape
  readonly messages: ModelMessage[]
  readonly tools: Record<string, Tool>
  readonly toolChoice?: "auto" | "required" | "none"
  readonly temperature?: number
  readonly topP?: number
  readonly topK?: number
  readonly maxOutputTokens?: number
  readonly providerOptions?: Record<string, any>
  readonly headers: Record<string, string>
  readonly abort: AbortSignal
}

export function status(input: Pick<StreamInput, "model" | "provider" | "auth">): RuntimeStatus {
  return statusWithFetch(input, providerFetch(input))
}

function statusWithFetch(
  input: Pick<StreamInput, "model" | "provider" | "auth">,
  fetch: typeof globalThis.fetch | undefined,
): RuntimeStatus {
  const providerID = input.model.providerID
  if (providerID !== "openai" && providerID !== "anthropic" && !providerID.startsWith("opencode"))
    return { type: "unsupported", reason: "provider is not openai, opencode, or anthropic" }
  const npm = input.model.api.npm
  if (npm !== "@ai-sdk/openai" && npm !== "@ai-sdk/openai-compatible" && npm !== "@ai-sdk/anthropic")
    return { type: "unsupported", reason: "provider package is not OpenAI, OpenAI-compatible, or Anthropic" }
  if (input.auth?.type === "oauth" && !(input.provider.id === "openai" && fetch)) {
    return { type: "unsupported", reason: "OAuth auth requires a provider fetch override" }
  }

  const apiKey = typeof input.provider.options.apiKey === "string" ? input.provider.options.apiKey : input.provider.key
  if (!apiKey) return { type: "unsupported", reason: "API key is not configured" }

  return {
    type: "supported",
    apiKey,
    baseURL: typeof input.provider.options.baseURL === "string" ? input.provider.options.baseURL : undefined,
  }
}

export function stream(input: StreamInput): StreamResult {
  const fetch = providerFetch(input)
  const current = statusWithFetch(input, fetch)
  if (current.type === "unsupported") return current

  // Integration point with @opencode-ai/llm: native-request lowers session data
  // into an LLMRequest, then LLMClient handles route selection and transport.
  //
  // ProviderTransform.providerOptions builds AI-SDK-shaped options for the
  // selected SDK key (e.g. "openai") and the native LLM SDK reads the same
  // keys via OpenAIOptions.* (store, reasoningEffort, reasoningSummary,
  // include, textVerbosity, promptCacheKey). Both sides intentionally use
  // OpenAI's official wire field names, so this is identity, not translation
  // — if a field ever needs to differ between the two surfaces, the
  // translation belongs here, not split across both packages.
  // meta/muse-spark only supports "auto" for tool_choice -- defense-in-depth
  // coercion (primary normalization lives in LLM.Service, but this is also a
  // direct entry point).
  const effectiveToolChoice =
    input.model.providerID === "meta" && input.toolChoice && input.toolChoice !== "auto"
      ? undefined
      : input.toolChoice
  const tools = nativeTools(input.tools, input)
  const request = LLMNative.request({
    model: input.model,
    apiKey: current.apiKey,
    baseURL: current.baseURL,
    messages: ProviderTransform.message(input.messages, input.model, input.providerOptions ?? {}),
    toolChoice: effectiveToolChoice,
    temperature: input.temperature,
    topP: input.topP,
    topK: input.topK,
    maxOutputTokens: input.maxOutputTokens,
    providerOptions: ProviderTransform.providerOptions(input.model, input.providerOptions ?? {}),
    headers: { ...providerHeaders(input.provider.options.headers), ...input.headers },
  })
  const stream = Stream.scoped(
    Stream.unwrap(
      Effect.gen(function* () {
        const settlements = yield* FiberSet.make<void>()
        const results = yield* Queue.unbounded<LLMEvent, Cause.Done>()
        const held: ToolCall[] = []
        let ran = false
        // The reply ended, or started a tool call, without ever saying how it finished.
        let finished = false
        let started = false
        const broken = () =>
          Stream.fail(
            new ProviderError.ResponseStreamError(
              "Provider stream ended without a usable finish_reason; tool calls were not run. " +
                "For a provider that never sends one, set options.requireFinishReason to false.",
            ),
          )
        // As in tool-release.ts. The openai-chat protocol builds no call without a finish_reason, so a started
        // tool input is all that shows one was lost; the option cannot recover those.
        const atEnd = Stream.suspend((): Stream.Stream<LLMEvent, ProviderError.ResponseStreamError> => {
          if (finished || ran) return Stream.empty
          if (held.length > 0 && input.provider.options["requireFinishReason"] === false)
            return Stream.fromIterable(held.splice(0)).pipe(Stream.flatMap(dispatch))
          return held.splice(0).length > 0 || started ? broken() : Stream.empty
        })
        const dispatch = (call: ToolCall) =>
          Stream.make<[LLMEvent]>(call).pipe(
            Stream.concat(
              Stream.fromEffectDrain(
                ToolRuntime.dispatch(tools, call).pipe(
                  Effect.flatMap((dispatched) => Queue.offerAll(results, dispatched.events)),
                  Effect.catchCause((cause) => Queue.failCause(results, cause)),
                  Effect.asVoid,
                  FiberSet.run(settlements, { startImmediately: true }),
                ),
              ),
            ),
          )
        const provider = input.llmClient
          .stream(
            LLMRequest.update(request, {
              tools: [...request.tools, ...toDefinitions(tools)],
            }),
          )
          .pipe(
            // opencode 82ee0a4ed (#75447), 132d6f2c8 (#75446) pendingCalls: the same release rule as
            // tool-release.ts, over native events. A held call is neither emitted nor dispatched.
            Stream.flatMap((event): Stream.Stream<LLMEvent, ProviderError.ResponseStreamError> => {
              if (event.type === "tool-input-start") started = true
              if (event.type === "finish") finished = true
              if (event.type === "tool-call" && !event.providerExecuted) {
                held.push(event)
                return Stream.empty
              }
              const ended = event.type === "step-finish" || event.type === "finish"
              const confirmed = ended && (event.reason === "stop" || event.reason === "tool-calls")
              if (confirmed || BLOCK_START.has(event.type)) {
                const released = held.splice(0)
                ran ||= released.length > 0
                return Stream.fromIterable(released).pipe(Stream.flatMap(dispatch), Stream.concat(Stream.make(event)))
              }
              if (ended && held.splice(0).length > 0 && event.reason === "unknown" && !ran)
                return broken()
              return Stream.make(event)
            }),
            Stream.concat(atEnd),
            Stream.concat(
              Stream.fromEffectDrain(
                FiberSet.awaitEmpty(settlements).pipe(Effect.andThen(Queue.end(results)), Effect.asVoid),
              ),
            ),
          )
        return provider.pipe(Stream.concat(Stream.fromQueue(results)))
      }),
    ),
  )

  return {
    ...current,
    stream: fetch ? stream.pipe(Stream.provideService(FetchHttpClient.Fetch, fetch)) : stream,
  }
}

function providerFetch(input: Pick<StreamInput, "provider" | "auth">): typeof globalThis.fetch | undefined {
  if (input.provider.id !== "openai" || input.auth?.type !== "oauth") return undefined
  const value: unknown = input.provider.options.fetch
  if (typeof value !== "function") return undefined
  return value as typeof globalThis.fetch
}

function providerHeaders(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  )
}

function nativeSchema(value: unknown): JsonSchema {
  if (!value || typeof value !== "object") return { type: "object", properties: {} }
  if ("jsonSchema" in value && value.jsonSchema && typeof value.jsonSchema === "object")
    return value.jsonSchema as JsonSchema
  return asSchema(value as Parameters<typeof asSchema>[0]).jsonSchema as JsonSchema
}

export function nativeTools(tools: Record<string, Tool>, input: Pick<StreamInput, "messages" | "abort">) {
  return Object.fromEntries(
    Object.entries(tools).map(([name, item]) => [
      name,
      // Tool execution remains opencode-owned. The native runtime only adapts
      // the @opencode-ai/llm tool call back into the AI SDK Tool.execute shape.
      NativeTool.make({
        description: item.description ?? "",
        jsonSchema: nativeSchema(item.inputSchema),
        execute: (args: unknown, ctx) =>
          Effect.tryPromise({
            try: () => {
              if (!item.execute) throw new Error(`Tool has no execute handler: ${name}`)
              return item.execute(args, {
                toolCallId: ctx?.id ?? name,
                messages: input.messages,
                abortSignal: input.abort,
              })
            },
            catch: (error) => new ToolFailure({ message: errorMessage(error), error }),
          }),
      }),
    ]),
  )
}

export * as LLMNativeRuntime from "./native-runtime"
