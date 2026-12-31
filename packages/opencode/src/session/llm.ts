import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { llmClient } from "@opencode-ai/core/effect/app-node-platform"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Provider } from "@/provider/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { Context, Effect, Layer } from "effect"
import * as Stream from "effect/Stream"
import { streamText, wrapLanguageModel, type ModelMessage, type Tool } from "ai"
import type { LLMEvent } from "@opencode-ai/llm"
import { LLMClient } from "@opencode-ai/llm/route"
import type { LLMClientService } from "@opencode-ai/llm/route"
import { GitLabWorkflowLanguageModel } from "gitlab-ai-provider"
import { ProviderTransform } from "@/provider/transform"
import { Config } from "@/config/config"
import { Agent } from "@/agent/agent"
import { Plugin } from "@/plugin"
import { Permission } from "@/permission"
import { EventV2Bridge } from "@/event-v2-bridge"
import { EventV2 } from "@opencode-ai/core/event"
import { Wildcard } from "@/util/wildcard"
import { SessionID } from "@/session/schema"
import { Auth } from "@/auth"
import { EffectBridge } from "@/effect/bridge"
import { RuntimeFlags } from "@/effect/runtime-flags"
import * as Option from "effect/Option"
import * as OtelTracer from "@effect/opentelemetry/Tracer"
import { LLMAISDK } from "./llm/ai-sdk"
import { LLMNativeRuntime } from "./llm/native-runtime"
import { LLMRequestPrep } from "./llm/request"
import { parseUsage } from "./llm/usage"
import { holdToolCalls } from "./llm/tool-release"
import { beginMainRequest, endMainRequest, lastMainRequestEnd } from "@opencode-ai/core/session/request-activity"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import type { Supervisor } from "@opencode-ai/supervisor/schema"
import { liveness } from "@opencode-ai/supervisor/stuck-evidence"
import { SYSTEM_SPAWNED_AGENT_TYPES } from "@/agent/config"
import { Global } from "@opencode-ai/core/global"
import { isMemoryWriteEnabled } from "@/memory/write-gate"
import { memoryInstructions } from "./memory-instructions"
import { subagentMemoryNote } from "./memory-teaching"
import { SystemPrompt } from "./system"
import { SessionToolChoice } from "./tool-choice"

export const OUTPUT_TOKEN_MAX = ProviderTransform.OUTPUT_TOKEN_MAX

// Fleet roster ported from MiMo v0.1.12 session/llm.ts:74-85.
// Em dashes in the reference header are ASCII-normalized per repo language rule.
export const ROSTER_HEADER =
  'Your fleet - your routable child sessions right now. This list is internal working context, not output: never repeat it, or these session ids and titles, back to the user - report the routing DECISION instead ("routing this to the docs child"). Format is id | title | agent | status:'
export const ROSTER_IDLE_LIMIT = 5

type RosterChild = {
  supervisor: Pick<Supervisor, "sessionID" | "agent" | "lastTurnTime" | "status" | "lastOutcome" | "lastActivityTime" | "time" | "instanceID">
  title: string
}

export function fleetRoster(children: RosterChild[], now = Date.now(), instanceID?: string): string | undefined {
  const routable = children
    .filter(({ supervisor }) => !SYSTEM_SPAWNED_AGENT_TYPES.has(supervisor.agent))
    .map(({ supervisor, title }) => ({ supervisor, title, live: liveness(supervisor, { now, instanceID }) }))
    .filter(({ live }) => live !== "failure" && live !== "cancelled")
  const working = routable.filter(({ live }) => live === "progressing" || live === "stalled")
  const idle = routable
    .filter(({ live }) => live === "idle")
    .sort((a, b) => b.supervisor.lastTurnTime - a.supervisor.lastTurnTime)
    .slice(0, ROSTER_IDLE_LIMIT)
  const lines = [...working, ...idle].map(
    ({ supervisor, title, live }) => `  ${supervisor.sessionID} | ${title} | ${supervisor.agent} | ${live}`,
  )
  if (lines.length === 0) return
  return `${ROSTER_HEADER}\n${lines.join("\n")}`
}

export type StreamInput = {
  user: SessionV1.User
  sessionID: string
  parentSessionID?: string
  model: Provider.Model
  agent: Agent.Info
  permission?: PermissionV1.Ruleset
  system: string[]
  prebuiltSystem?: string[]
  prefixMessageCount?: number
  messages: ModelMessage[]
  small?: boolean
  tools: Record<string, Tool>
  /** Advertise only these tools in the request; execution-time refusals are separate. */
  toolSchema?: readonly string[]
  retries?: number
  toolChoice?: "auto" | "required" | "none"
}

export type StreamRequest = StreamInput & {
  abort: AbortSignal
}

export interface Interface {
  readonly stream: (input: StreamInput) => Stream.Stream<LLMEvent, unknown>
  readonly buildSystemArray: (input: {
    agent: Agent.Info
    model: Provider.Model
    system: string[]
    user?: SessionV1.User
    sessionID: string
    agentID?: string
    webfetch?: boolean
  }) => Effect.Effect<string[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/LLM") {}

export const use = serviceUse(Service)

const live: Layer.Layer<
  Service,
  never,
  | Auth.Service
  | Config.Service
  | Provider.Service
  | Plugin.Service
  | Permission.Service
  | EventV2Bridge.Service
  | LLMClientService
  | RuntimeFlags.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const auth = yield* Auth.Service
    const config = yield* Config.Service
    const provider = yield* Provider.Service
    const plugin = yield* Plugin.Service
    const perm = yield* Permission.Service
    const events = yield* EventV2Bridge.Service
    const llmClient = yield* LLMClient.Service
    const flags = yield* RuntimeFlags.Service

    const requestRole = (input: StreamInput) =>
      input.agent.name === "checkpoint-writer" ? ("writer" as const) : ("main" as const)

    const run = Effect.fn("LLM.run")(function* (input: StreamRequest) {
      yield* Effect.logInfo("stream", {
        providerID: input.model.providerID,
        modelID: input.model.id,
        "session.id": input.sessionID,
        small: (input.small ?? false).toString(),
        agent: input.agent.name,
        mode: input.agent.mode,
      })

      const [language, cfg, item, info] = yield* Effect.all(
        [
          provider.getLanguage(input.model),
          config.get(),
          provider.getProvider(input.model.providerID),
          auth.get(input.model.providerID),
        ],
        { concurrency: "unbounded" },
      )

      const isWorkflow = language instanceof GitLabWorkflowLanguageModel
      const prepared = yield* LLMRequestPrep.prepare({
        ...input,
        provider: item,
        auth: info,
        plugin,
        flags,
        isWorkflow,
      })
      // meta/muse-spark only supports "auto" for tool_choice
      // AI_APICallError: only "auto" is supported. Unlike deepseek's
      // thinking-mode workaround, meta's restriction is unconditional, so any
      // non-auto value must be coerced to auto (undefined defaults to auto).
      // Structured-output ("required") and max-steps ("none") enforcement for
      // meta relies on prompt-based alternatives already injected by prompt.ts:
      // STRUCTURED_OUTPUT_SYSTEM_PROMPT and MAX_STEPS_PROMPT.
      // Other endpoints are learned when they refuse it (tool-choice.ts).
      const effectiveToolChoice = SessionToolChoice.effective(input.model, input.toolChoice)

      // Wire up toolExecutor for DWS workflow models so that tool calls
      // from the workflow service are executed via opencode's tool system
      // and results sent back over the WebSocket.
      const bridge = yield* EffectBridge.make()
      if (language instanceof GitLabWorkflowLanguageModel) {
        const workflowModel = language as GitLabWorkflowLanguageModel & {
          sessionID?: string
          sessionPreapprovedTools?: string[]
          approvalHandler?: (approvalTools: { name: string; args: string }[]) => Promise<{ approved: boolean }>
        }
        workflowModel.sessionID = input.sessionID
        workflowModel.systemPrompt = prepared.system.join("\n")
        workflowModel.toolExecutor = async (toolName, argsJson, _requestID) => {
          const t = prepared.tools[toolName]
          if (!t || !t.execute) {
            return { result: "", error: `Unknown tool: ${toolName}` }
          }
          try {
            const result = await t.execute!(JSON.parse(argsJson), {
              toolCallId: _requestID,
              messages: input.messages,
              abortSignal: input.abort,
            })
            const output = typeof result === "string" ? result : (result?.output ?? JSON.stringify(result))
            return {
              result: output,
              metadata: typeof result === "object" ? result?.metadata : undefined,
              title: typeof result === "object" ? result?.title : undefined,
            }
          } catch (e: any) {
            return { result: "", error: e.message ?? String(e) }
          }
        }

        const ruleset = Agent.runtimePermission(input.agent, input.permission)
        workflowModel.sessionPreapprovedTools = Object.keys(prepared.tools).filter((name) => {
          return Permission.lastMatches(ruleset, name).every((match) => match?.action !== "ask")
        })

        const approvedToolsForSession = new Set<string>()
        workflowModel.approvalHandler = bridge.bind(async (approvalTools) => {
          const uniqueNames = [...new Set(approvalTools.map((t: { name: string }) => t.name))] as string[]
          // Auto-approve tools that were already approved in this session
          // (prevents infinite approval loops for server-side MCP tools)
          if (uniqueNames.every((name) => approvedToolsForSession.has(name))) {
            return { approved: true }
          }

          const id = PermissionV1.ID.ascending()
          let unsub: EventV2.Unsubscribe | undefined
          try {
            unsub = await bridge.promise(
              events.listen((event) => {
                if (event.type !== Permission.Event.Replied.type) return Effect.void
                const data = event.data as EventV2.Data<typeof Permission.Event.Replied>
                if (data.requestID !== id) return Effect.void
                void data.reply
                return Effect.void
              }),
            )
            const toolPatterns = approvalTools.map((t: { name: string; args: string }) => {
              try {
                const parsed = JSON.parse(t.args) as Record<string, unknown>
                const title = (parsed?.title ?? parsed?.name ?? "") as string
                return title ? `${t.name}: ${title}` : t.name
              } catch {
                return t.name
              }
            })
            const uniquePatterns = [...new Set(toolPatterns)] as string[]
            await bridge.promise(
              perm.ask({
                id,
                sessionID: SessionID.make(input.sessionID),
                permission: "workflow_tool_approval",
                patterns: uniquePatterns,
                metadata: { tools: approvalTools },
                always: uniquePatterns,
                ruleset: [],
              }),
            )
            for (const name of uniqueNames) approvedToolsForSession.add(name)
            workflowModel.sessionPreapprovedTools = [...(workflowModel.sessionPreapprovedTools ?? []), ...uniqueNames]
            return { approved: true }
          } catch {
            return { approved: false }
          } finally {
            if (unsub) await bridge.promise(unsub)
          }
        })
      }

      const tracer = cfg.experimental?.openTelemetry
        ? Option.getOrUndefined(yield* Effect.serviceOption(OtelTracer.OtelTracer))
        : undefined
      const telemetryTracer = tracer
        ? new Proxy(tracer, {
            get(target, prop, receiver) {
              if (prop !== "startSpan") return Reflect.get(target, prop, receiver)
              return (...args: Parameters<typeof target.startSpan>) => {
                const span = target.startSpan(...args)
                span.setAttribute("session.id", input.sessionID)
                return span
              }
            },
          })
        : undefined

      const requestLog = {
        role: requestRole(input),
        sessionHeader:
          prepared.headers["x-opencode-session"] ??
          prepared.headers["x-session-affinity"] ??
          prepared.headers["x-opencode-session-id"] ??
          "",
        prefixHash: prepared.prefixHash,
        gapMs: (() => {
          if (requestRole(input) !== "writer") return null
          const ended = lastMainRequestEnd(input.parentSessionID ?? input.sessionID)
          return ended === undefined ? null : Date.now() - ended
        })(),
        providerID: input.model.providerID,
        modelID: input.model.id,
      }

      // Runtime seam: native is an opt-in adapter over @opencode-ai/llm. It
      // either returns a ready LLMEvent stream or a concrete fallback reason.
      if (flags.experimentalNativeLlm) {
        const native = LLMNativeRuntime.stream({
          model: input.model,
          provider: item,
          auth: info,
          llmClient,
          messages: prepared.messages,
          tools: prepared.tools,
          toolChoice: effectiveToolChoice,
          temperature: prepared.params.temperature,
          topP: prepared.params.topP,
          topK: prepared.params.topK,
          maxOutputTokens: prepared.params.maxOutputTokens,
          providerOptions: prepared.params.options,
          headers: prepared.headers,
          abort: input.abort,
        })
        if (native.type === "supported") {
          yield* Effect.logInfo("llm runtime selected", {
            "llm.runtime": "native",
            "llm.provider": input.model.providerID,
            "llm.model": input.model.id,
          })
          return {
            type: "native" as const,
            stream: native.stream,
            requestLog,
          }
        }
        yield* Effect.logInfo("llm runtime selected", {
          "llm.runtime": "ai-sdk",
          "llm.provider": input.model.providerID,
          "llm.model": input.model.id,
          "llm.native_unsupported_reason": native.reason,
        })
        yield* Effect.logInfo("native runtime unavailable; falling back to ai-sdk", {
          providerID: input.model.providerID,
          modelID: input.model.id,
          "session.id": input.sessionID,
          small: (input.small ?? false).toString(),
          agent: input.agent.name,
          mode: input.agent.mode,
          reason: native.reason,
        })
      }

      yield* Effect.logInfo("llm runtime selected", {
        "llm.runtime": "ai-sdk",
        "llm.provider": input.model.providerID,
        "llm.model": input.model.id,
      })
      // Default runtime path: AI SDK owns provider execution and tool dispatch;
      // LLMAISDK.toLLMEvents below normalizes fullStream parts for the processor.
      return {
        type: "ai-sdk" as const,
        requestLog,
        result: streamText({
          onError(error) {
            bridge.fork(
              Effect.logError("stream error", {
                providerID: input.model.providerID,
                modelID: input.model.id,
                "session.id": input.sessionID,
                small: (input.small ?? false).toString(),
                agent: input.agent.name,
                mode: input.agent.mode,
                error,
              }),
            )
          },
          // Copilot returns the authoritative billed amount only in provider-specific response fields.
          includeRawChunks: input.model.providerID.includes("github-copilot"),
          async experimental_repairToolCall(failed) {
            const lower = failed.toolCall.toolName.toLowerCase()
            if (lower !== failed.toolCall.toolName && prepared.tools[lower]) {
              return {
                ...failed.toolCall,
                toolName: lower,
              }
            }
            return {
              ...failed.toolCall,
              input: JSON.stringify({
                tool: failed.toolCall.toolName,
                error: failed.error.message,
              }),
              toolName: "invalid",
            }
          },
          temperature: prepared.params.temperature,
          topP: prepared.params.topP,
          topK: prepared.params.topK,
          providerOptions: ProviderTransform.providerOptions(input.model, prepared.params.options),
          // ai 6.0.231 parses a repaired call against the active tools only, so `invalid` has to be one of them;
          // transformParams below keeps it out of the request. Opencode 1.19.6 llm.ts filters it here.
          activeTools: Object.keys(prepared.tools),
          tools: prepared.tools,
          toolChoice: effectiveToolChoice,
          maxOutputTokens: prepared.params.maxOutputTokens,
          abortSignal: input.abort,
          headers: prepared.headers,
          maxRetries: input.retries ?? 0,
          messages: prepared.messages,
          // The system messages are our own; without this ai 6.0.259 (index.mjs:2242) warns on the console, over the screen.
          allowSystemInMessages: true,
          model: wrapLanguageModel({
            model: language,
            middleware: [
              {
                specificationVersion: "v3" as const,
                async transformParams(args) {
                  if (args.type === "stream") {
                    // @ts-expect-error
                    args.params.prompt = ProviderTransform.message(
                      args.params.prompt,
                      input.model,
                      prepared.messageTransformOptions,
                    )
                  }
                  const offered = args.params.tools?.filter((tool) => tool.name !== "invalid")
                  if (offered?.length) args.params.tools = offered
                  else {
                    delete args.params.tools
                    delete args.params.toolChoice
                  }
                  return args.params
                },
                async wrapStream({ doStream }) {
                  const result = await doStream()
                  // Provider option, never a request field: only for providers that send no finish_reason.
                  const requireFinishReason = item.options["requireFinishReason"] !== false
                  return { ...result, stream: holdToolCalls(result.stream, { requireFinishReason }) }
                },
              },
            ],
          }),
          experimental_telemetry: {
            isEnabled: cfg.experimental?.openTelemetry,
            // Hordecode: prompt and output text are exported only with experimental.openTelemetryContent; upstream session/llm.ts:343-349 records them by default.
            recordInputs: cfg.experimental?.openTelemetryContent === true,
            recordOutputs: cfg.experimental?.openTelemetryContent === true,
            functionId: "session.llm",
            tracer: telemetryTracer,
            metadata: {
              userId: cfg.username ?? "unknown",
              sessionId: input.sessionID,
            },
          },
        }),
      }
    })

    const stream: Interface["stream"] = (input) =>
      Stream.scoped(
        Stream.unwrap(
          Effect.gen(function* () {
            const role = requestRole(input)
            if (role === "main") {
              yield* Effect.acquireRelease(
                Effect.sync(() => beginMainRequest(input.sessionID)),
                () => Effect.sync(() => endMainRequest(input.sessionID)),
              )
            }
            const ctrl = yield* Effect.acquireRelease(
              Effect.sync(() => new AbortController()),
              (ctrl) => Effect.sync(() => ctrl.abort()),
            )

            const result = yield* run({ ...input, abort: ctrl.signal })

            if (result.type === "native") return result.stream

            // Adapter seam: both runtimes expose the same LLMEvent stream. Native
            // already returns one; AI SDK streams are converted here.
            const state = LLMAISDK.adapterState()
            return Stream.fromAsyncIterable(result.result.fullStream, (e) =>
              e instanceof Error ? e : new Error(String(e)),
            ).pipe(
              Stream.mapEffect((event) =>
                Effect.gen(function* () {
                  if (event.type === "finish-step") {
                    const parsed = parseUsage((event as { usage?: unknown }).usage)
                    yield* Effect.logDebug("llm request", {
                      role: result.requestLog.role,
                      session_header: result.requestLog.sessionHeader,
                      prefix_hash: result.requestLog.prefixHash,
                      gap_ms: result.requestLog.gapMs,
                      provider_id: result.requestLog.providerID,
                      model_id: result.requestLog.modelID,
                      input_tokens: parsed.inputTokens,
                      cached_tokens: parsed.cachedInputTokens,
                      output_tokens: parsed.outputTokens,
                      cached_field_present: parsed.cachedFieldPresent,
                    })
                  }
                  // Hordecode: carry the provider raw finish reason onto the step-finish event.
                  const events = yield* LLMAISDK.toLLMEvents(state, event)
                  const rawFinish = (event as { rawFinishReason?: unknown }).rawFinishReason
                  if (event.type !== "finish-step" || typeof rawFinish !== "string") return events
                  return events.map((e) => (e.type === "step-finish" ? { ...e, rawFinish } : e))
                }),
              ),
              Stream.flatMap((events) => Stream.fromIterable(events)),
            )
          }),
        ),
      )

    const buildSystemArray: Interface["buildSystemArray"] = (input) =>
      Effect.gen(function* () {
        const system: string[] = []
        const base = [
          ...(input.agent.prompt ? [input.agent.prompt] : SystemPrompt.provider(input.model, { webfetch: input.webfetch })),
          ...input.system,
          ...(input.user?.system ? [input.user.system] : []),
        ]
          .filter((x) => x)
          .join("\n")
        if (base) system.push(base)
        const supervisorRegistry = yield* Effect.serviceOption(SupervisorRegistryService.Service)
        if (Option.isSome(supervisorRegistry)) {
          const serves = yield* supervisorRegistry.value
            .servesCheckpoint(SessionID.make(input.sessionID), input.agentID ?? "")
            .pipe(Effect.orElseSucceed(() => false))
          if (serves) {
            const block = memoryInstructions({
              servesCheckpoint: true,
              memoryRoot: Global.Path.memory,
              writable: isMemoryWriteEnabled(yield* config.get()),
            })
            if (block) system.push(block)
          }
        }
        // Subagent return-contract line; upstream 1.19.6 llm.ts:467-498 has none.
        const note = subagentMemoryNote(input.agent)
        if (note) system.push(note)
        // Fleet roster per request, ported from MiMo v0.1.12
        // session/llm.ts:362-405; only the experimental orchestrator agent qualifies.
        if (input.agent.name === "orchestrator" && Option.isSome(supervisorRegistry)) {
          const children = yield* supervisorRegistry.value
            .listPeerChildren(SessionID.make(input.sessionID), input.agentID ?? "main")
            .pipe(Effect.orElseSucceed(() => []))
          const roster = fleetRoster(children, Date.now(), supervisorRegistry.value.instanceID)
          if (roster) system.push(roster)
        }
        yield* plugin.trigger(
          "experimental.chat.system.transform",
          { sessionID: input.sessionID, model: input.model },
          { system },
        )
        return system.length <= 1 ? system : [system.filter((x) => x).join("\n\n")]
      })

    return Service.of({ stream, buildSystemArray })
  }),
)

export const hasToolCalls = LLMRequestPrep.hasToolCalls

export const node = LayerNode.make({
  service: Service,
  layer: live,
  deps: [
    Auth.node,
    Config.node,
    Provider.node,
    Plugin.node,
    Permission.node,
    EventV2Bridge.node,
    llmClient,
    RuntimeFlags.node,
  ],
})

export * as LLM from "./llm"
