import { toolInputRunaway } from "./degenerate-step"
import { abortReason } from "./stop-reason"
import * as CacheWatch from "./cache-watch"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Image } from "@/image/image"
import { createRepetitionMonitor } from "./degenerate-step"
// MiMo 0.1.12 packages/opencode/src/session/processor.ts:27 (text n-gram monitor).
import { createTextNgramMonitor } from "@opencode-ai/core/session/prompt/text-ngram-detection"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Cause, Deferred, Effect, Exit, Layer, Context, Option, Scope, Schema } from "effect"
import * as Stream from "effect/Stream"
import type { ModelMessage } from "ai"
import { Agent } from "@/agent/agent"
import { Config } from "@/config/config"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { Snapshot } from "@/snapshot"
import { Session } from "./session"
import { LLM } from "./llm"
import { MessageV2 } from "./message-v2"
import { databaseErrorInfo } from "@opencode-ai/core/database/error"
import { contextWindow, isOverflow } from "./overflow"
import { PartID } from "./schema"
import { Token } from "@/util/token"
import type { SessionID } from "./schema"
import { SessionRetry } from "./retry"
import { SessionToolChoice } from "./tool-choice"
import { confirmsToolCalls } from "./llm/tool-release"
import { SessionStatus } from "./status"
import { SessionSummary } from "./summary"
import type { Provider } from "@/provider/provider"
import { Question } from "@/question"
import { errorMessage } from "@/util/error"
import { askTimeoutNoteText, duration as askDuration, parseAskTimeout } from "./ask-timeout-note"
import { isRecord } from "@/util/record"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Bus } from "@opencode-ai/bus"
import { Database } from "@opencode-ai/core/database/database"
import { SessionCallTable } from "@opencode-ai/core/session/call.sql"
import { Metrics } from "@opencode-ai/core/metrics"
import { Usage, type LLMEvent } from "@opencode-ai/llm"
import { monitor as tryBestMonitor, type TryBestIncident } from "./try-best-detector"
import { chatSpanAttributes, chatSpanName, recordChatMetrics, type ChatSpanInput } from "./chat-span"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Otlp } from "@opencode-ai/core/observability/otlp"
import { healDsmlToolCalls, type DsmlCall } from "@opencode-ai/core/session/dsml"
import { DOOM_LOOP_THRESHOLD, isDoomLoop } from "./doom-loop"


// Type extraction helpers for version mismatches between opencode and core
function extractModelId(model: unknown): string | null {
  if (typeof model === "object" && model !== null) {
    const m = model as { modelID?: string; id?: string }
    return m.modelID ?? m.id ?? null
  }
  return null
}

function extractProviderId(model: unknown): string | null {
  if (typeof model === "object" && model !== null) {
    const m = model as { providerID?: string }
    return m.providerID ?? null
  }
  return null
}

function extractTokenProperty(tokens: unknown, prop: string): number {
  if (typeof tokens === "object" && tokens !== null) {
    const t = tokens as { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }
    switch (prop) {
      case "input": return t.input ?? 0
      case "output": return t.output ?? 0
      case "reasoning": return t.reasoning ?? 0
      case "cache_read": return t.cache?.read ?? 0
      case "cache_write": return t.cache?.write ?? 0
    }
  }
  return 0
}

function describeTryBest(incident: TryBestIncident) {
  if (incident.reason === "edit_repeat") return `A near-identical edit to ${incident.evidence.path ?? "the same file"} repeated ${incident.evidence.count} times.`
  if (incident.reason === "bash_retry") return `The same failing command was retried ${incident.evidence.count} times without an intervening successful edit.`
  return `${incident.evidence.count} consecutive ${incident.evidence.action ?? "same-kind"} actions made no observable progress.`
}
export const rollbackStepParts = Effect.fn("SessionProcessor.rollbackStepParts")(function* (input: {
  getPart: (partID: PartID) => Effect.Effect<SessionV1.Part | undefined>
  removePart: (partID: PartID) => Effect.Effect<unknown>
  partIDs: readonly PartID[]
}) {
  yield* Effect.forEach(
    input.partIDs,
    (partID) =>
      Effect.gen(function* () {
        const part = yield* input.getPart(partID)
        // MiMo 0.1.12 packages/opencode/src/session/processor.ts:820-832.
        // Deviation: keep tool parts that already left `pending` so a completed side effect
        // keeps its record when the step is retried; remove all other step parts.
        if (part?.type === "tool" && part.state.status !== "pending") return
        yield* input.removePart(partID).pipe(Effect.ignore)
      }),
    { discard: true },
  )
})

export type Result = "compact" | "stop" | "continue" | "text-repeat" | "recover"

function coerceStringifiedJSON(value: unknown): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        return coerceStringifiedJSON(JSON.parse(trimmed))
      } catch {
        return value
      }
    }
    return value
  }
  if (Array.isArray(value)) return value.map(coerceStringifiedJSON)
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, coerceStringifiedJSON(v)]),
    )
  }
  return value
}

const OPERATION_TOOLS = new Set(["supervisor", "task", "cron", "session"])

function coerceFlatOperation(value: unknown, toolName?: string): unknown {
  if (toolName !== undefined && !OPERATION_TOOLS.has(toolName)) return value
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value
  const obj = value as Record<string, unknown>
  if ("operation" in obj) {
    const op = obj["operation"]
    if (op !== null && typeof op === "object" && !Array.isArray(op)) {
      const opObj = op as Record<string, unknown>
      if (typeof opObj["action"] !== "string") {
        if (typeof obj["action"] === "string") {
          opObj["action"] = obj["action"]
          return value
        }
        if (
          typeof opObj["subagent_type"] === "string" ||
          typeof opObj["prompt"] === "string" ||
          typeof opObj["description"] === "string"
        ) {
          opObj["action"] = "run"
          return value
        }
      }
    } else if (typeof op === "string") {
      try {
        const parsed = JSON.parse(op.trim())
        if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
          obj["operation"] = coerceStringifiedJSON(parsed)
          return coerceFlatOperation(obj, toolName)
        }
      } catch {}
    }
    return value
  }
  if (typeof obj["action"] === "string") return { operation: obj }
  if (
    typeof obj["subagent_type"] === "string" ||
    typeof obj["prompt"] === "string" ||
    typeof obj["description"] === "string"
  ) {
    return { operation: { action: "run", ...obj } }
  }
  return value
}

function normalizeToolInput(value: unknown, toolName?: string): unknown {
  return coerceFlatOperation(coerceStringifiedJSON(value), toolName)
}

export type ProposedToolCall = {
  toolCallId: string
  toolName: string
  input: Record<string, any>
  providerMetadata?: Record<string, any>
}

export type ReplayInput = {
  reasoning?: string
  reasoningMetadata?: Record<string, any>
  text?: string
  textMetadata?: Record<string, any>
  toolCalls: ProposedToolCall[]
  finishReason: string
  usage?: Usage
  providerMetadata?: Record<string, any>
  tools: Record<string, { execute?: (input: Record<string, unknown>, options: Record<string, unknown>) => Promise<unknown> }>
  messages: ModelMessage[]
  selection?: { winner: number; total: number; unjudged?: boolean }
  thinkingMs?: number
  overhead?: { cost: number; tokensIn: number; tokensOut: number }
}

export interface Handle {
  readonly message: SessionV1.Assistant
  readonly updateToolCall: (
    toolCallID: string,
    update: (part: SessionV1.ToolPart) => SessionV1.ToolPart,
  ) => Effect.Effect<SessionV1.ToolPart | undefined>
  readonly completeToolCall: (
    toolCallID: string,
    output: {
      title: string
      metadata: Record<string, any>
      output: string
      attachments?: SessionV1.FilePart[]
    },
  ) => Effect.Effect<void>
  readonly process: (streamInput: LLM.StreamInput) => Effect.Effect<Result>
  readonly replay: (input: ReplayInput) => Effect.Effect<Result>
  readonly recoveryError?: SessionV1.Assistant["error"]
}

type Input = {
  assistantMessage: SessionV1.Assistant
  sessionID: SessionID
  model: Provider.Model
}

export interface Interface {
  readonly create: (input: Input) => Effect.Effect<Handle>
}

type ToolCall = {
  partID: SessionV1.ToolPart["id"]
  messageID: SessionV1.ToolPart["messageID"]
  sessionID: SessionV1.ToolPart["sessionID"]
  done: Deferred.Deferred<void>
}

interface ProcessorContext extends Input {
  toolcalls: Record<string, ToolCall>
  shouldBreak: boolean
  snapshot: string | undefined
  blocked: boolean
  needsCompaction: boolean
  // F4b: the stream was cut for repetition; the step ends as a clean stop.
  repetitionCut: boolean
  // F4c: usage reported before a cut ends the step, and whether a step-finish was already written.
  partialUsage?: Usage
  stepFinished: boolean
  monitoring: boolean
  sawToolCall: boolean
  // Bytes and start time of each streaming tool-call input.
  toolInput: Map<string, { bytes: number; start: number }>
  // Tool calls already checked for doom_loop in the current step (one ask per step).
  doomLoopChecked: Set<string>
  sawVisibleText: boolean
  retryStop?: SessionRetry.PolicyStop
  // A transient/capacity failure after streamed output: the typed error to surface if the
  // loop's bounded continuation is exhausted, instead of ending this step.
  recoveryError?: SessionV1.Assistant["error"]
  currentText: SessionV1.TextPart | undefined
  reasoningMap: Record<string, SessionV1.ReasoningPart>
  stopReason?: string | null
  stopErrorType?: string | null
  /** Tools of the running turn. A DSML envelope is healed only into a tool this turn may call. */
  tools?: ReplayInput["tools"]
  /** The calls of a healed DSML envelope, waiting to run. */
  healed?: DsmlCall[]
  // MiMo 0.1.12 packages/opencode/src/session/processor.ts:820-832 (roll back
  // the parts created by a step whose stream errored, so the retry does not stack on them).
  stepPartIds: SessionV1.ToolPart["id"][]
  // MiMo 0.1.12 packages/opencode/src/session/processor.ts:183,239 (text n-gram cut).
  textNgramRepeat: boolean
  textNgramMonitor: ReturnType<typeof createTextNgramMonitor>
}

type StreamEvent = LLMEvent

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionProcessor") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const session = yield* Session.Service
    const config = yield* Config.Service
    const snapshot = yield* Snapshot.Service
    const agents = yield* Agent.Service
    const llm = yield* LLM.Service
    const permission = yield* Permission.Service
    const plugin = yield* Plugin.Service
    const summary = yield* SessionSummary.Service
    const scope = yield* Scope.Scope
    const status = yield* SessionStatus.Service
    const image = yield* Image.Service
    const events = yield* EventV2Bridge.Service
    const bus = yield* Bus.Service
    const database = yield* Database.Service
    const turnBudgets = new Map<string, { turnID: string; budget: SessionRetry.TurnBudget }>()

    const create = Effect.fn("SessionProcessor.create")(function* (input: Input) {
      // Pre-capture snapshot before the LLM stream starts. The AI SDK
      // may execute tools internally before emitting start-step events,
      // so capturing inside the event handler can be too late.
      const initialSnapshot = yield* snapshot.track()
      const ctx: ProcessorContext = {
        assistantMessage: input.assistantMessage,
        sessionID: input.sessionID,
        model: input.model,
        toolcalls: {},
        shouldBreak: false,
        snapshot: initialSnapshot,
        blocked: false,
        needsCompaction: false,
        repetitionCut: false,
        partialUsage: undefined,
        stepFinished: false,
        monitoring: false,
        sawToolCall: false,
        toolInput: new Map(),
        doomLoopChecked: new Set(),
        sawVisibleText: false,
        retryStop: undefined,
        recoveryError: undefined,
        currentText: undefined,
        reasoningMap: {},
        tools: undefined,
        healed: undefined,
        stepPartIds: [],
        textNgramRepeat: false,
        textNgramMonitor: createTextNgramMonitor(),
      }
      let aborted = false
      // F4b: one monitor per processor, reset for every step.
      const repetition = createRepetitionMonitor()

      const cfg = yield* config.get()
      const tryBestConfig = cfg.experimental?.try_best
      const tryBest = Flag.HORDECODE_ENABLE_TRY_BEST_HANDOFF
        ? tryBestMonitor(input.sessionID, input.assistantMessage.agentID, tryBestConfig)
        : undefined

      let streamStartMs: number | undefined
      let firstTokenMs: number | undefined
      const markFirstToken = () => {
        if (firstTokenMs === undefined) firstTokenMs = performance.now()
      }
      function classifyError(e: unknown): string | null {
        if (!e) return null
        const msg = e instanceof Error ? e.message : String(e)
        if (/abort/i.test(msg)) return "abort"
        if (/timeout/i.test(msg)) return "timeout"
        if (/rate.?limit|429/i.test(msg)) return "rate_limit"
        if (/auth|unauthorized|401|403/i.test(msg)) return "auth"
        if (/context.*overflow|token.*limit/i.test(msg)) return "context_overflow"
        if (/schema|invalid.*arg/i.test(msg)) return "schema_error"
        return "provider_error"
      }

      const detectTryBest = Effect.fn("SessionProcessor.detectTryBest")(function* (part: SessionV1.ToolPart) {
        if (ctx.blocked) return
        const incident = tryBest?.consume(part)
        if (!incident) return
        tryBest?.reset()
        ctx.blocked = true
        ctx.stopReason = "blocked_try_best"
        ctx.stopErrorType = "blocked_try_best"
        const detail = describeTryBest(incident)
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: ctx.assistantMessage.id,
          sessionID: ctx.sessionID,
          type: "text",
          text: `Try-best loop detected; this turn was paused. ${detail}`,
          synthetic: true,
          metadata: {
            origin: {
              kind: "try_best",
              providerID: input.model.providerID,
              modelID: input.model.id,
              incident,
            },
          },
          time: { start: Date.now(), end: Date.now() },
        }).pipe(Effect.ignore)
        yield* bus.publish(Session.Event.TryBestDetected, {
          sessionID: ctx.sessionID,
          agentID: ctx.assistantMessage.agentID,
          providerID: input.model.providerID,
          modelID: input.model.id,
          ...incident,
        }).pipe(Effect.ignore)
        yield* bus.publish(Metrics.TryBestDetected, {
          sessionID: ctx.sessionID,
          reason: incident.reason,
          provider: input.model.providerID,
          model_id: input.model.id,
          count: incident.evidence?.count ?? 1,
        }).pipe(Effect.ignore)
      })

      const parse = (e: unknown) =>
        MessageV2.fromError(e, {
          providerID: input.model.providerID,
          aborted,
        })

      const settleToolCall = Effect.fn("SessionProcessor.settleToolCall")(function* (toolCallID: string) {
        const done = ctx.toolcalls[toolCallID]?.done
        delete ctx.toolcalls[toolCallID]
        if (done) yield* Deferred.succeed(done, undefined).pipe(Effect.ignore)
      })

      const readToolCall = Effect.fn("SessionProcessor.readToolCall")(function* (toolCallID: string) {
        const call = ctx.toolcalls[toolCallID]
        if (!call) return undefined
        const part = yield* session.getPart({
          partID: call.partID,
          messageID: call.messageID,
          sessionID: call.sessionID,
        })
        if (!part || part.type !== "tool") {
          delete ctx.toolcalls[toolCallID]
          return undefined
        }
        return { call, part }
      })

      const updateToolCall = Effect.fn("SessionProcessor.updateToolCall")(function* (
        toolCallID: string,
        update: (part: SessionV1.ToolPart) => SessionV1.ToolPart,
      ) {
        const match = yield* readToolCall(toolCallID)
        if (!match) return undefined
        const part = yield* session.updatePart(update(match.part))
        ctx.toolcalls[toolCallID] = {
          ...match.call,
          partID: part.id,
          messageID: part.messageID,
          sessionID: part.sessionID,
        }
        return part
      })

      const completeToolCall = Effect.fn("SessionProcessor.completeToolCall")(function* (
        toolCallID: string,
        output: {
          title: string
          metadata: Record<string, any>
          output: string
          attachments?: SessionV1.FilePart[]
        },
      ) {
        const match = yield* readToolCall(toolCallID)
        if (!match || match.part.state.status !== "running") return
        const part = yield* session.updatePart({
          ...match.part,
          state: {
            status: "completed",
            input: match.part.state.input,
            output: output.output,
            metadata: output.metadata,
            title: output.title,
            time: { start: match.part.state.time.start, end: Date.now() },
            attachments: output.attachments,
          },
        })
        yield* detectTryBest(part)
        yield* settleToolCall(toolCallID)
      })

      const writeAskTimeoutNote = Effect.fn("SessionProcessor.writeAskTimeoutNote")(function* (
        messageID: SessionV1.Info["id"],
        text: string,
        meta: Record<string, unknown>,
        key: "permissionTimeout" | "permissionRejected" = "permissionTimeout",
      ) {
        const enabled = yield* config.get().pipe(
          Effect.map((c) => c.notices !== false),
          Effect.orElseSucceed(() => true),
        )
        if (!enabled) return
        const now = Date.now()
        yield* session
          .updatePart({
            id: PartID.ascending(),
            messageID,
            sessionID: ctx.assistantMessage.sessionID,
            type: "text",
            text: `permission: ${text}`,
            synthetic: true,
            ignored: true,
            time: { start: now, end: now },
            metadata: { [key]: meta },
          })
          .pipe(Effect.ignore)
      })

      const failToolCall = Effect.fn("SessionProcessor.failToolCall")(function* (toolCallID: string, error: unknown) {
        const match = yield* readToolCall(toolCallID)
        if (!match || match.part.state.status !== "running") return false
        const recoverable = (error as { recoverable?: unknown })?.recoverable === true
        const part = yield* session.updatePart({
          ...match.part,
          state: {
            status: "error",
            input: match.part.state.input,
            error: errorMessage(error),
            // Keep metadata streamed while running so failures retain progress detail (e.g. execute's child calls).
            metadata: recoverable
              ? { ...match.part.state.metadata, recoverable: true }
              : match.part.state.metadata,
            time: { start: match.part.state.time.start, end: Date.now() },
          },
        })
        yield* detectTryBest(part)
        // Hordecode: an unanswered permission prompt that timed out gets one visible info note next to the row
        // (one per tool call: failToolCall returns early once the part is no longer running).
        const timedOut = part.state.status === "error" ? parseAskTimeout(part.tool, part.state.error) : undefined
        if (timedOut) yield* writeAskTimeoutNote(part.messageID, askTimeoutNoteText(timedOut), { ...timedOut, callID: part.callID })
        if (error instanceof PermissionV1.RejectedError || error instanceof Question.RejectedError) {
          // Hordecode-own: the rejection ends the turn without a reply of the model, so one line says why it
          // stopped. One Reject answers every waiting call; only the first of them writes it.
          if (ctx.shouldBreak && !ctx.blocked)
            yield* writeAskTimeoutNote(
              part.messageID,
              error instanceof Question.RejectedError
                ? "The question was dismissed, so the turn stopped. Send a message to go on."
                : `${part.tool} was rejected, so the turn stopped. Send a message to go on.`,
              { tool: part.tool, callID: part.callID },
              "permissionRejected",
            )
          ctx.blocked = ctx.shouldBreak
          if (ctx.blocked) {
            ctx.stopReason = "permission_deny"
            ctx.stopErrorType = "permission_deny"
          }
        }
        yield* settleToolCall(toolCallID)
        return true
      })

      const finishReasoning = Effect.fn("SessionProcessor.finishReasoning")(function* (reasoningID: string) {
        if (!(reasoningID in ctx.reasoningMap)) return
        // oxlint-disable-next-line no-self-assign -- reactivity trigger
        ctx.reasoningMap[reasoningID].text = ctx.reasoningMap[reasoningID].text
        ctx.reasoningMap[reasoningID].time = { ...ctx.reasoningMap[reasoningID].time, end: Date.now() }
        yield* session.updatePart(ctx.reasoningMap[reasoningID])
        delete ctx.reasoningMap[reasoningID]
      })

      const ensureToolCall = Effect.fn("SessionProcessor.ensureToolCall")(function* (input: {
        id: string
        name: string
        providerExecuted?: boolean
      }) {
        const existing = yield* readToolCall(input.id)
        if (existing) {
          if (!input.providerExecuted || existing.part.metadata?.providerExecuted) return existing
          const part = yield* session.updatePart({
            ...existing.part,
            metadata: { ...existing.part.metadata, providerExecuted: true },
          })
          ctx.toolcalls[input.id] = {
            ...existing.call,
            partID: part.id,
            messageID: part.messageID,
            sessionID: part.sessionID,
          }
          return { call: ctx.toolcalls[input.id], part }
        }
        const part = yield* session.updatePart({
          id: PartID.ascending(),
          messageID: ctx.assistantMessage.id,
          sessionID: ctx.assistantMessage.sessionID,
          type: "tool",
          tool: input.name,
          callID: input.id,
          state: { status: "pending", input: {}, raw: "" },
          metadata: input.providerExecuted ? { providerExecuted: true } : undefined,
        } satisfies SessionV1.ToolPart)
        ctx.stepPartIds.push(part.id)
        ctx.toolcalls[input.id] = {
          done: yield* Deferred.make<void>(),
          partID: part.id,
          messageID: part.messageID,
          sessionID: part.sessionID,
        }
        return { call: ctx.toolcalls[input.id], part }
      })

      const isFilePart = (value: unknown): value is SessionV1.FilePart => Schema.is(SessionV1.FilePart)(value)

      const toolResultOutput = (
        value: Extract<StreamEvent, { type: "tool-result" }>,
      ): { title: string; metadata: Record<string, any>; output: string; attachments?: SessionV1.FilePart[] } => {
        if (isRecord(value.result.value) && typeof value.result.value.output === "string") {
          return {
            title: typeof value.result.value.title === "string" ? value.result.value.title : value.name,
            metadata: isRecord(value.result.value.metadata) ? value.result.value.metadata : {},
            output: value.result.value.output,
            attachments: Array.isArray(value.result.value.attachments)
              ? value.result.value.attachments.filter(isFilePart)
              : undefined,
          }
        }
        return {
          title: value.name,
          metadata: value.result.type === "json" && isRecord(value.result.value) ? value.result.value : {},
          output:
            typeof value.result.value === "string" ? value.result.value : (JSON.stringify(value.result.value) ?? ""),
        }
      }

      // MiMo 0.1.12 packages/opencode/src/session/processor.ts:404-407 (during-stream n-gram check).
      const checkTextNgram = Effect.fnUntraced(function* (text: string) {
        if (!ctx.monitoring || ctx.textNgramRepeat || !ctx.textNgramMonitor) return
        if (!ctx.textNgramMonitor.append(text)) return
        ctx.textNgramRepeat = true
        const now = Date.now()
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: ctx.assistantMessage.id,
          sessionID: ctx.assistantMessage.sessionID,
          type: "text",
          text: "",
          synthetic: true,
          ignored: true,
          time: { start: now, end: now },
          metadata: { textNgramRepeat: true },
        } satisfies SessionV1.TextPart)
        yield* Effect.logInfo("text-ngram:cut", { "session.id": ctx.sessionID })
      })

      const handleEvent = Effect.fnUntraced(function* (value: StreamEvent) {
        // F4c: a cut can end the step before any step-finish; keep the last usage the provider sent.
        if ((value as { usage?: Usage }).usage) ctx.partialUsage = (value as { usage: Usage }).usage
        switch (value.type) {
          case "reasoning-start":
            if (value.id in ctx.reasoningMap) return
            ctx.reasoningMap[value.id] = {
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "reasoning",
              text: "",
              time: { start: Date.now() },
              metadata: value.providerMetadata,
            }
            yield* session.updatePart(ctx.reasoningMap[value.id])
            ctx.stepPartIds.push(ctx.reasoningMap[value.id].id)
            return

          case "reasoning-delta":
            // Match dev: silently drop orphan deltas (no preceding reasoning-start).
            if (!(value.id in ctx.reasoningMap)) return
            ctx.reasoningMap[value.id].text += value.text
            if (value.providerMetadata) ctx.reasoningMap[value.id].metadata = value.providerMetadata
            yield* session.updatePartDelta({
              sessionID: ctx.reasoningMap[value.id].sessionID,
              messageID: ctx.reasoningMap[value.id].messageID,
              partID: ctx.reasoningMap[value.id].id,
              field: "text",
              delta: value.text,
            })

            yield* checkTextNgram(value.text)

            // F4b: never cut after a tool call, while a DSML envelope is streaming, or on a replay.
            if (ctx.monitoring && !ctx.repetitionCut && !ctx.sawToolCall && !value.text.includes("\uFF5CDSML\uFF5C") && repetition.append(value.text)) {
              ctx.repetitionCut = true
              const now = Date.now()
              yield* session.updatePart({
                id: PartID.ascending(),
                messageID: ctx.assistantMessage.id,
                sessionID: ctx.assistantMessage.sessionID,
                type: "text",
                text: "",
                synthetic: true,
                ignored: true,
                time: { start: now, end: now },
                metadata: { repetitionCut: true },
              } satisfies SessionV1.TextPart)
              yield* Effect.logInfo("repetition:cut", { "session.id": ctx.sessionID })
            }
            return

          case "reasoning-end":
            if (value.providerMetadata && value.id in ctx.reasoningMap) {
              ctx.reasoningMap[value.id].metadata = value.providerMetadata
            }
            yield* finishReasoning(value.id)
            return

          case "tool-input-start":
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.name}`)
            }
            yield* ensureToolCall(value)
            return

          case "tool-input-delta": {
            // Hordecode-own: a model streamed one `compress` call's arguments for 9+ min
            // (5 MB); bytes kept arriving, so the chunk timeout never fired and the turn looked frozen. One tool
            // input is capped by size and time; the turn stops with a message that names the tool.
            const seen = ctx.toolInput.get(value.id) ?? { bytes: 0, start: Date.now() }
            seen.bytes += value.text.length
            ctx.toolInput.set(value.id, seen)
            const runaway = toolInputRunaway(seen, Date.now())
            if (runaway) throw new Error(runaway)
            yield* ensureToolCall(value)
            return
          }

          case "tool-input-end": {
            yield* ensureToolCall(value)
            return
          }

          case "tool-call": {
            // F4b: sticky for the step; a settled tool must not re-open the repetition window.
            ctx.sawToolCall = true
            if (ctx.assistantMessage.summary) {
              throw new Error(`Tool call not allowed while generating summary: ${value.name}`)
            }
            yield* ensureToolCall(value)
            const input = isRecord(value.input) ? value.input : { value: value.input }
            yield* updateToolCall(value.id, (match) => ({
              ...match,
              tool: value.name,
              state:
                match.state.status === "running"
                  ? { ...match.state, input }
                  : {
                      status: "running",
                      input,
                      time: { start: Date.now() },
                    },
              metadata: match.metadata?.providerExecuted
                ? { ...value.providerMetadata, providerExecuted: true }
                : value.providerMetadata,
            }))

            // Hordecode-own (doom_loop unit, session/doom-loop.ts): count consecutive steps, not the
            // parallel calls of one step; departs from opencode 1.19.6 session/processor.ts:353-369.
            const signature = `${value.name}\u0000${JSON.stringify(input)}`
            if (ctx.doomLoopChecked.has(signature)) return
            ctx.doomLoopChecked.add(signature)
            const recent = yield* MessageV2.page({
              sessionID: ctx.assistantMessage.sessionID,
              limit: DOOM_LOOP_THRESHOLD + 1,
              agentID: ctx.assistantMessage.agentID ?? "main",
            }).pipe(
              Effect.provideService(Database.Service, database),
              Effect.catch(() => Effect.succeed({ items: [] as Parameters<typeof isDoomLoop>[0][number][] })),
            )
            if (!isDoomLoop(recent.items, ctx.assistantMessage.id, value.name, input)) return

            const agent = yield* agents.get(ctx.assistantMessage.agent)
            // Hordecode-own: the session's own rules count as for every other tool ask (session/tools.ts:159);
            // opencode 1.19.6 session/processor.ts:377 passes agent.permission only, which ignored a session
            // allow-all once repeats across steps could reach this ask.
            const info = yield* session.get(ctx.assistantMessage.sessionID).pipe(Effect.option)
            yield* permission
              .ask({
                permission: "doom_loop",
                patterns: [value.name],
                sessionID: ctx.assistantMessage.sessionID,
                metadata: { tool: value.name, input },
                always: [value.name],
                ruleset: Agent.runtimePermission(agent, Option.isSome(info) ? info.value.permission : undefined),
              })
              .pipe(
                Effect.catchIf(
                  (error) =>
                    error instanceof PermissionV1.DeniedError ||
                    error instanceof PermissionV1.RejectedError ||
                    // Hordecode-own: an unanswered ask (permission/index.ts timeout) stops as a doom_loop too.
                    error instanceof PermissionV1.TimeoutError,
                  (error) =>
                    Effect.gen(function* () {
                      // Hordecode: an unanswered repeated-call ask stops the turn; leave one visible note.
                      if (error instanceof PermissionV1.TimeoutError)
                        yield* writeAskTimeoutNote(
                          ctx.assistantMessage.id,
                          `The repeated-call prompt for ${value.name} timed out after ${askDuration(error.seconds)}; the turn stopped.`,
                          { tool: value.name, seconds: error.seconds, command: false, doomLoop: true },
                        )
                      ctx.stopReason = "doom_loop"
                      ctx.stopErrorType = "doom_loop"
                      ctx.blocked = ctx.shouldBreak
                    }),
                ),
              )
            return
          }

          case "tool-result": {
            const toolCall = yield* readToolCall(value.id)
            if (!toolCall && value.result.type === "error") return
            if (value.result.type === "error") {
              yield* failToolCall(value.id, value.result.value)
              return
            }
            const rawOutput = toolResultOutput(value)
            const normalized = yield* Effect.forEach(rawOutput.attachments ?? [], (attachment) =>
              attachment.mime.startsWith("image/")
                ? image.normalize(attachment).pipe(
                    Effect.catchIf(
                      (error) => error instanceof Image.ResizerUnavailableError,
                      () => Effect.succeed(attachment),
                    ),
                    Effect.exit,
                  )
                : Effect.succeed(Exit.succeed<SessionV1.FilePart>(attachment)),
            )
            const omitted = normalized.filter(Exit.isFailure).length
            const attachments = normalized.filter(Exit.isSuccess).map((item) => item.value)
            const output = {
              ...rawOutput,
              output:
                omitted === 0
                  ? rawOutput.output
                  : `${rawOutput.output}\n\n[${omitted} image${omitted === 1 ? "" : "s"} omitted: could not be resized below the image size limit.]`,
              attachments: attachments.length ? attachments : undefined,
            }
            yield* completeToolCall(value.id, output)
            return
          }

          case "tool-error": {
            yield* failToolCall(value.id, value.error ?? new Error(value.message))
            return
          }

          case "provider-error":
            throw new Error(value.message)

          case "step-start": {
            ctx.doomLoopChecked.clear()
            if (!ctx.snapshot) ctx.snapshot = yield* snapshot.track()
            const part = yield* session.updatePart({
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              snapshot: ctx.snapshot,
              type: "step-start",
            })
            ctx.stepPartIds.push(part.id)
            return
          }

          case "step-finish": {
            // F4c: a real step-finish owns the accounting; the cut path below must not add a second one.
            ctx.stepFinished = true
            const completedSnapshot = yield* snapshot.track()
            yield* Effect.forEach(Object.keys(ctx.reasoningMap), finishReasoning)
            // Anthropic reports thinking blocks it removed before the model saw the
            // prompt. Prefix mismatches mean opencode changed history behind a signed
            // block; log them so the churn can be tracked down.
            const dropped = isRecord(value.providerMetadata?.anthropic)
              ? value.providerMetadata.anthropic.inputTransformations
              : undefined
            if (Array.isArray(dropped) && dropped.length > 0) {
              yield* Effect.logWarning("thinking blocks dropped by provider", {
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.id,
                model: ctx.model.id,
                transformations: JSON.stringify(dropped),
              })
            }
            const usage = Session.getUsage({
              model: ctx.model,
              usage: value.usage ?? new Usage({}),
              metadata: value.providerMetadata,
            })
            ctx.assistantMessage.finish = value.reason
            // Hordecode: persist the provider raw finish reason for diagnostics.
            const rawFinish = (value as { rawFinish?: unknown }).rawFinish
            if (typeof rawFinish === "string" && rawFinish.length > 0) ctx.assistantMessage.rawFinish = rawFinish
            ctx.assistantMessage.cost += usage.cost
            ctx.assistantMessage.tokens = usage.tokens
            if (ctx.model.cost.cache.read > 0 && CacheWatch.observe(ctx.assistantMessage.sessionID, usage.tokens)) {
              yield* Effect.logWarning("prompt cache was not read on two consecutive large turns", {
                sessionID: ctx.assistantMessage.sessionID,
                model: ctx.model.id,
                input: usage.tokens.input,
                cacheWrite: usage.tokens.cache.write,
              })
            }
            yield* session.updatePart({
              id: PartID.ascending(),
              reason: value.reason,
              snapshot: completedSnapshot,
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "step-finish",
              tokens: usage.tokens,
              cost: usage.cost,
            })
            yield* session.updateMessage(ctx.assistantMessage)
            yield* Effect.gen(function* () {
              const finishReason = typeof value.reason === "string" ? value.reason : (value.reason as { type?: string })?.type ?? null
              const modelId = extractModelId(ctx.model)
              const providerId = extractProviderId(ctx.model)
              const latencyMs = streamStartMs !== undefined ? Math.round(performance.now() - streamStartMs) : null
              const ttftMs = streamStartMs !== undefined && firstTokenMs !== undefined ? Math.round(firstTokenMs - streamStartMs) : null
              const derivedErrorType = ctx.stopErrorType ?? (finishReason === "error" ? (classifyError(value.reason) ?? "provider_error") : null)
              const derivedStopReason = ctx.stopReason ?? (finishReason === "stop" && ctx.blocked ? "blocked" : null)
              // Hordecode: one chat span per step with usage and cost (no content); exported only when OTLP is configured.
              const chatInput: ChatSpanInput = { providerID: providerId, modelID: modelId, sessionID: ctx.assistantMessage.sessionID, finishReason, tokens: usage.tokens, cost: usage.cost ?? 0, latencyMs, ttftMs }
              yield* Effect.void.pipe(Effect.withSpan(chatSpanName(modelId), { kind: "client", attributes: chatSpanAttributes(chatInput) }))
              // Hordecode: model-call metrics, only when an OTLP metrics endpoint is configured.
              if (Otlp.metricsEnabled) yield* recordChatMetrics(chatInput)
              yield* database.db
                .insert(SessionCallTable)
                .values({
                  call_id: PartID.ascending(),
                  session_id: ctx.assistantMessage.sessionID,
                  message_id: ctx.assistantMessage.id,
                  provider_id: providerId ?? "unknown",
                  model_id: modelId ?? "unknown",
                  variant: null,
                  tokens_input: extractTokenProperty(usage.tokens, "input"),
                  tokens_output: extractTokenProperty(usage.tokens, "output"),
                  tokens_reasoning: extractTokenProperty(usage.tokens, "reasoning"),
                  tokens_cache_read: extractTokenProperty(usage.tokens, "cache_read"),
                  tokens_cache_write: extractTokenProperty(usage.tokens, "cache_write"),
                  latency_ms: latencyMs,
                  ttft_ms: ttftMs,
                  finish_reason: finishReason,
                  error_type: derivedErrorType,
                  stop_reason: derivedStopReason,
                  cost_microusd: Math.round((usage.cost ?? 0) * 1_000_000),
                  time_created: Date.now(),
                  time_updated: Date.now(),
                })
                .run()
              ctx.stopReason = null
              ctx.stopErrorType = null
            }).pipe(Effect.tapError((e) => Effect.logWarning("session_call insert failed", { error: String(e) })), Effect.ignore)
            if (ctx.snapshot) {
              const patch = yield* snapshot.patch(ctx.snapshot)
              if (patch.files.length) {
                yield* session.updatePart({
                  id: PartID.ascending(),
                  messageID: ctx.assistantMessage.id,
                  sessionID: ctx.sessionID,
                  type: "patch",
                  hash: patch.hash,
                  files: patch.files,
                })
              }
              ctx.snapshot = undefined
            }
            yield* summary
              .summarize({
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.parentID,
              })
              .pipe(Effect.ignore, Effect.forkIn(scope))
            if (
              !ctx.assistantMessage.summary &&
              isOverflow({ cfg: yield* config.get(), tokens: usage.tokens, model: ctx.model })
            ) {
              ctx.needsCompaction = true
            }
            return
          }

          case "text-start":
            ctx.currentText = {
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.assistantMessage.sessionID,
              type: "text",
              text: "",
              time: { start: Date.now() },
              metadata: value.providerMetadata,
            }
            yield* session.updatePart(ctx.currentText)
            ctx.stepPartIds.push(ctx.currentText.id)
            return

          case "text-delta":
            if (!ctx.currentText) return
            ctx.currentText.text += value.text
            if (value.text.length > 0) ctx.sawVisibleText = true
            if (value.providerMetadata) ctx.currentText.metadata = value.providerMetadata
            yield* session.updatePartDelta({
              sessionID: ctx.currentText.sessionID,
              messageID: ctx.currentText.messageID,
              partID: ctx.currentText.id,
              field: "text",
              delta: value.text,
            })

            yield* checkTextNgram(value.text)

            // F4b: never cut after a tool call, while a DSML envelope is streaming, or on a replay.
            if (ctx.monitoring && !ctx.repetitionCut && !ctx.sawToolCall && !value.text.includes("\uFF5CDSML\uFF5C") && repetition.append(value.text)) {
              ctx.repetitionCut = true
              const now = Date.now()
              yield* session.updatePart({
                id: PartID.ascending(),
                messageID: ctx.assistantMessage.id,
                sessionID: ctx.assistantMessage.sessionID,
                type: "text",
                text: "",
                synthetic: true,
                ignored: true,
                time: { start: now, end: now },
                metadata: { repetitionCut: true },
              } satisfies SessionV1.TextPart)
              yield* Effect.logInfo("repetition:cut", { "session.id": ctx.sessionID })
            }
            return

          case "text-end":
            if (!ctx.currentText) return
            // oxlint-disable-next-line no-self-assign -- reactivity trigger
            ctx.currentText.text = ctx.currentText.text
            ctx.currentText.text = (yield* plugin.trigger(
              "experimental.text.complete",
              {
                sessionID: ctx.sessionID,
                messageID: ctx.assistantMessage.id,
                partID: ctx.currentText.id,
              },
              { text: ctx.currentText.text },
            )).text
            // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/processor.ts:526 (the text-end
            // case) - a model that writes its tool call as a DSML envelope is healed here, in the
            // stream, before the turn ends. An envelope this path refuses (unknown tool, malformed
            // markup) stays text and the retry and salvage paths take over.
            const tools = ctx.tools
            const healed = tools ? healDsmlToolCalls(ctx.currentText.text) : undefined
            if (
              healed &&
              tools &&
              healed.calls.length > 0 &&
              healed.calls.every((call) => Object.hasOwn(tools, call.name))
            ) {
              ctx.currentText.text = healed.text
              ctx.healed = healed.calls
              yield* Effect.logInfo("dsml:heal", {
                "session.id": ctx.sessionID,
                messageID: ctx.assistantMessage.id,
                calls: healed.calls.length,
              })
            }
            {
              const end = Date.now()
              ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
            }
            if (value.providerMetadata) ctx.currentText.metadata = value.providerMetadata
            yield* session.updatePart(ctx.currentText)
            ctx.currentText = undefined
            return

          case "finish":
            return
        }
      })

      // The one tool-call path: a structured call from the provider and a call healed out of a DSML
      // envelope both go through it, so the tool part, the permission ask, the plugin hooks and the
      // agent tool allowlist are the same for both. FORK_DELTA: no upstream counterpart (the fork's
      // replay path).
      const executeToolCall = Effect.fnUntraced(function* (input: {
        call: ProposedToolCall
        tools: ReplayInput["tools"]
        messages: ModelMessage[]
        abortSignal: AbortSignal
      }) {
        const { call, tools, messages, abortSignal } = input
        yield* handleEvent({
          type: "tool-input-start",
          id: call.toolCallId,
          name: call.toolName,
          providerMetadata: call.providerMetadata,
        } as unknown as StreamEvent)
        yield* handleEvent({
          type: "tool-call",
          id: call.toolCallId,
          name: call.toolName,
          input: call.input,
          providerMetadata: call.providerMetadata,
        } as unknown as StreamEvent)
        const t = tools[call.toolName]
        if (!t || !t.execute) {
          yield* handleEvent({
            type: "tool-error",
            id: call.toolCallId,
            name: call.toolName,
            message: `Tool "${call.toolName}" has no executor`,
            error: new Error(`Tool "${call.toolName}" has no executor`),
          } as unknown as StreamEvent) // opencode/src/session/processor.ts:1036 (constructed tool-error event) vs StreamEvent union
          return
        }
        const normalizedInput = normalizeToolInput(call.input, call.toolName) as Record<string, unknown>
        // opencode/src/session/processor.ts:1040 (tool info schema structure) vs runtime tool definition
        const schemaCandidate = (t as unknown as { inputSchema?: { "~standard"?: { validate?: (v: unknown) => unknown } } })
          .inputSchema?.["~standard"]?.validate
        if (schemaCandidate) {
          const v = schemaCandidate(normalizedInput) as { issues?: unknown[] }
          const maybePromise = v as Promise<{ issues?: unknown[] }>
          const res = typeof (maybePromise as Promise<unknown>).then === "function" ? yield* Effect.promise(() => maybePromise) : v
          if ((res as { issues?: unknown[] }).issues?.length) {
            yield* handleEvent({
              type: "tool-error",
              id: call.toolCallId,
              name: call.toolName,
              message: `Invalid arguments for ${call.toolName}: ${JSON.stringify((res as { issues?: unknown[] }).issues)}`,
              error: new Error(JSON.stringify((res as { issues?: unknown[] }).issues)),
            } as unknown as StreamEvent)
            return
          }
        }
        const outcome = yield* Effect.tryPromise({
          try: () =>
            t.execute!(normalizedInput as never, {
              toolCallId: call.toolCallId,
              messages,
              abortSignal,
            }),
          catch: (e) => e,
        }).pipe(
          Effect.map((output) => ({ ok: true as const, output })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
        )
        if (!outcome.ok) {
          yield* handleEvent({
            type: "tool-error",
            id: call.toolCallId,
            name: call.toolName,
            message: errorMessage(outcome.error),
            error: outcome.error,
          } as unknown as StreamEvent)
          return
        }
        yield* handleEvent({
          type: "tool-result",
          id: call.toolCallId,
          name: call.toolName,
          result: { type: "json" as const, value: outcome.output },
        } as unknown as StreamEvent)
      })

      const cleanup = Effect.fn("SessionProcessor.cleanup")(function* () {
        if (ctx.snapshot) {
          const patch = yield* snapshot.patch(ctx.snapshot)
          if (patch.files.length) {
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: ctx.assistantMessage.id,
              sessionID: ctx.sessionID,
              type: "patch",
              hash: patch.hash,
              files: patch.files,
            })
          }
          ctx.snapshot = undefined
        }

        if (ctx.currentText) {
          const end = Date.now()
          ctx.currentText.time = { start: ctx.currentText.time?.start ?? end, end }
          yield* session.updatePart(ctx.currentText)
          ctx.currentText = undefined
        }

        for (const part of Object.values(ctx.reasoningMap)) {
          const end = Date.now()
          yield* session.updatePart({
            ...part,
            time: { start: part.time.start ?? end, end },
          })
        }
        ctx.reasoningMap = {}

        yield* Effect.forEach(
          Object.values(ctx.toolcalls),
          (call) => Deferred.await(call.done).pipe(Effect.timeout("250 millis"), Effect.ignore),
          { concurrency: "unbounded" },
        )

        for (const toolCallID of Object.keys(ctx.toolcalls)) {
          const match = yield* readToolCall(toolCallID)
          if (!match) continue
          const part = match.part
          const end = Date.now()
          const metadata = "metadata" in part.state && isRecord(part.state.metadata) ? part.state.metadata : {}
          yield* session.updatePart({
            ...part,
            state: {
              ...part.state,
              status: "error",
              error: "Tool execution aborted",
              metadata: { ...metadata, interrupted: true },
              time: { start: "time" in part.state ? part.state.time.start : end, end },
            },
          })
        }
        ctx.toolcalls = {}
        ctx.assistantMessage.time.completed = Date.now()
        yield* session.updateMessage(ctx.assistantMessage)
      })

      const halt = Effect.fn("SessionProcessor.halt")(function* (e: unknown) {
        yield* Effect.logError("process", {
          "session.id": input.sessionID,
          messageID: input.assistantMessage.id,
          error: errorMessage(e),
          stack: e instanceof Error ? e.stack : undefined,
          // DBX: name the native lock cause and the operation in the log too.
          database: databaseErrorInfo(e),
        })
        const original = parse(e)
        if (SessionV1.ContextOverflowError.isInstance(original)) {
          if ((yield* config.get()).compaction?.auto === false && !ctx.assistantMessage.summary) {
            ctx.assistantMessage.error = original
            ctx.assistantMessage.finish = "error"
            yield* events.publish(Session.Event.Error, { sessionID: ctx.sessionID, error: original })
            yield* status.set(ctx.sessionID, { type: "idle" })
            return
          }
          ctx.needsCompaction = true
          yield* events.publish(Session.Event.Error, { sessionID: ctx.sessionID, error: original })
          return
        }
        const api = SessionV1.APIError.isInstance(original) ? original.data : undefined
        const stop = ctx.retryStop
        const error =
          stop && (api || stop.class !== "permanent")
            ? (new SessionV1.APIError({
                message: stop.message,
                ...(api?.statusCode !== undefined ? { statusCode: api.statusCode } : {}),
                isRetryable: false,
                ...(api?.responseHeaders ? { responseHeaders: api.responseHeaders } : {}),
                ...(api?.responseBody !== undefined ? { responseBody: api.responseBody } : {}),
                metadata: {
                  ...api?.metadata,
                  retryClass: stop.class,
                  retryStop: stop.reason,
                  ...(stop.resetAt !== undefined ? { resetAt: String(stop.resetAt) } : {}),
                  ...(stop.action ? { action: JSON.stringify(stop.action) } : {}),
                },
              }).toObject() as NonNullable<typeof ctx.assistantMessage.error>)
            : original
        if (
          stop &&
          stop.reason === "no_replay" &&
          (stop.class === "transient" || stop.class === "capacity") &&
          (ctx.sawVisibleText || ctx.sawToolCall)
        ) {
          ctx.recoveryError = error
          yield* Effect.logInfo("midstream:recover", {
            "session.id": ctx.sessionID,
            messageID: ctx.assistantMessage.id,
            class: stop.class,
          })
          return
        }
        ctx.assistantMessage.error = error
        yield* events.publish(Session.Event.Error, {
          sessionID: ctx.assistantMessage.sessionID,
          error: ctx.assistantMessage.error,
        })
        yield* status.set(ctx.sessionID, { type: "idle" })
      })

      const process = Effect.fn("SessionProcessor.process")(function* (streamInput: LLM.StreamInput) {
        yield* Effect.logInfo("process", {
          "session.id": input.sessionID,
          messageID: input.assistantMessage.id,
        })
        // FORK_DELTA: no upstream counterpart. opencode v1.19.6 core/session/runner/llm.ts:361-371
        // refuses a second overflow after compaction; this fork can finish the intervening step and
        // reset that counter. A request whose system prompt alone exceeds the hard model window
        // cannot be saved by compaction, so stop it before the provider call.
        const cfg = yield* config.get()
        const contextLimit = contextWindow({ cfg, model: ctx.model }).hard
        const systemTokens = Token.estimate(streamInput.system.join("\n"))
        if (contextLimit > 0 && systemTokens > contextLimit) {
          const error = new SessionV1.ContextOverflowError({
            message:
              `System prompt alone exceeds the model context window: ` +
              `${systemTokens} estimated tokens > ${contextLimit} context tokens. ` +
              `Reduce the system prompt/tool set or use a model with a larger context window.`,
          }).toObject()
          ctx.assistantMessage.error = error
          ctx.assistantMessage.finish = "error"
          yield* session.updateMessage(ctx.assistantMessage)
          yield* events.publish(Session.Event.Error, { sessionID: ctx.sessionID, error })
          yield* status.set(ctx.sessionID, { type: "idle" })
          return "stop"
        }
        ctx.needsCompaction = false
        // F4b: the window is per step, so the retry starts with a clean buffer.
        repetition.reset()
        ctx.repetitionCut = false
        ctx.stepPartIds = []
        // MiMo 0.1.12 packages/opencode/src/session/processor.ts:799-800 (per-step reset).
        ctx.textNgramRepeat = false
        ctx.textNgramMonitor = createTextNgramMonitor()
        ctx.monitoring = true
        ctx.sawToolCall = false
        ctx.sawVisibleText = false
        ctx.retryStop = undefined
        ctx.recoveryError = undefined
        ctx.shouldBreak = cfg.experimental?.continue_loop_on_deny !== true
        // The tools of this turn: a DSML envelope is healed only into a tool this turn may call.
        ctx.tools = streamInput.tools as never
        const turnID = streamInput.user.id
        const current = turnBudgets.get(input.sessionID)
        const budget = current?.turnID === turnID ? current.budget : { spentMs: 0 }
        turnBudgets.set(input.sessionID, { turnID, budget })
        const isMain = !ctx.assistantMessage.agentID || ctx.assistantMessage.agentID === "main"
        const ctrl = new AbortController()

        return yield* Effect.gen(function* () {
          yield* Effect.gen(function* () {
            ctx.currentText = undefined
            ctx.reasoningMap = {}
            yield* status.set(ctx.sessionID, { type: "busy" })
            streamStartMs = performance.now()
            firstTokenMs = undefined
            const stream = llm.stream(streamInput)

            yield* stream.pipe(
              Stream.tap((event) =>
                Effect.gen(function* () {
                  if (event.type === "text-delta" || event.type === "reasoning-delta" || event.type === "tool-input-start" || event.type === "text-start" || event.type === "reasoning-start") markFirstToken()
                  yield* handleEvent(event as StreamEvent)
                }),
              ),
              // F4b: the cut ends the stream here; the provider request is aborted by the scope.
              // MiMo 0.1.12 packages/opencode/src/session/processor.ts:805 (cut on n-gram repeat).
              Stream.takeUntil(() => ctx.needsCompaction || ctx.repetitionCut || ctx.textNgramRepeat),
              Stream.runDrain,
            )
            // Hordecode-own (opencode 1.19.6 and MiMo 0.1.12 have no wait budget): the provider answered, so the budget
            // starts again. It bounds waiting without progress; summed over a turn of hours it ended the work at a
            // limit that was open again 19 s later.
            budget.spentMs = 0

            // FORK_DELTA: no upstream counterpart - a DSML envelope healed in the stream runs here,
            // through the same tool path a structured call takes. The turn goes on because the
            // assistant message holds a tool part, so the retry and salvage paths never see this stop.
            const healed = ctx.healed
            const tools = ctx.tools
            // opencode 132d6f2c8 (#75446) packages/ai/src/loop.ts pendingCalls: a cut-off or refused reply runs no call.
            const cutOff = !confirmsToolCalls(
              ctx.assistantMessage.finish,
              ctx.assistantMessage.rawFinish,
              (yield* config.get()).provider?.[ctx.model.providerID]?.options?.["requireFinishReason"] !== false,
            )
            if (healed && tools && healed.length > 0 && !ctx.needsCompaction && !cutOff) {
              ctx.healed = undefined
              for (const [index, call] of healed.entries()) {
                yield* executeToolCall({
                  call: {
                    toolCallId: `dsml_${ctx.assistantMessage.id}_${index}`,
                    toolName: call.name,
                    input: call.arguments,
                  },
                  tools,
                  messages: streamInput.messages,
                  abortSignal: ctrl.signal,
                })
              }
              ctx.assistantMessage.finish = "tool-calls"
              yield* session.updateMessage(ctx.assistantMessage)
            }
            // F4b: a cut stream ends as a clean stop; the finish gate classifies the marker as repetition.
            if (ctx.repetitionCut) {
              // F4c: the cut skipped step-finish, so synthesize it from the usage reported so far;
              // without it the step's tokens and cost never reach the message or the turn totals.
              if (!ctx.stepFinished) {
                const usage = Session.getUsage({
                  model: ctx.model,
                  usage: ctx.partialUsage ?? new Usage({}),
                  metadata: undefined,
                })
                ctx.assistantMessage.cost += usage.cost
                ctx.assistantMessage.tokens = usage.tokens
                yield* session.updatePart({
                  id: PartID.ascending(),
                  reason: "stop",
                  snapshot: yield* snapshot.track(),
                  messageID: ctx.assistantMessage.id,
                  sessionID: ctx.assistantMessage.sessionID,
                  type: "step-finish",
                  tokens: usage.tokens,
                  cost: usage.cost,
                })
              }
              ctx.assistantMessage.finish = "stop"
              yield* session.updateMessage(ctx.assistantMessage)
            } else if (ctx.textNgramRepeat) {
              // MiMo 0.1.12 packages/opencode/src/session/processor.ts:854 (text-repeat step end).
              if (!ctx.stepFinished) {
                const usage = Session.getUsage({
                  model: ctx.model,
                  usage: ctx.partialUsage ?? new Usage({}),
                  metadata: undefined,
                })
                ctx.assistantMessage.cost += usage.cost
                ctx.assistantMessage.tokens = usage.tokens
                yield* session.updatePart({
                  id: PartID.ascending(),
                  reason: "stop",
                  snapshot: yield* snapshot.track(),
                  messageID: ctx.assistantMessage.id,
                  sessionID: ctx.assistantMessage.sessionID,
                  type: "step-finish",
                  tokens: usage.tokens,
                  cost: usage.cost,
                })
              }
              ctx.assistantMessage.finish = "stop"
              yield* session.updateMessage(ctx.assistantMessage)
            }
          }).pipe(
            Effect.onInterrupt(() =>
              Effect.gen(function* () {
                aborted = true
                ctrl.abort()
                if (!ctx.assistantMessage.error) {
                  yield* halt(new DOMException(abortReason(ctx.sessionID), "AbortError"))
                }
              }),
            ),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => Effect.fail(Cause.squash(cause)),
            ),
            Effect.tapError(() => {
              const ids = ctx.stepPartIds
              ctx.stepPartIds = []
              return rollbackStepParts({
                partIDs: ids,
                getPart: (partID) =>
                  session.getPart({ sessionID: ctx.sessionID, messageID: ctx.assistantMessage.id, partID }),
                removePart: (partID) =>
                  session.removePart({ sessionID: ctx.sessionID, messageID: ctx.assistantMessage.id, partID }),
              })
            }),
            // The endpoint refused a forced tool choice: the same step once more without it, before the normal retry rules.
            Effect.retry({
              times: 1,
              while: (error) => {
                if (ctx.sawVisibleText || ctx.sawToolCall) return false
                const parsed = parse(error)
                return (
                  SessionV1.APIError.isInstance(parsed) &&
                  SessionToolChoice.learnRefusal(streamInput.model, streamInput.toolChoice, parsed.data.message)
                )
              },
            }),
            Effect.retry(
              SessionRetry.policy({
                provider: input.model.providerID,
                parse,
                budget,
                headless: !isMain,
                canRetry: () => !(ctx.sawVisibleText || ctx.sawToolCall),
                onStop: (info) =>
                  Effect.sync(() => {
                    ctx.retryStop = info
                  }),
                set: (info) =>
                  isMain
                    ? status.set(ctx.sessionID, {
                        type: "retry",
                        attempt: info.attempt,
                        max: info.max,
                        message: info.message,
                        action: info.action,
                        next: info.next,
                      })
                    : Effect.void,
              }),
            ),
            Effect.catch(halt),
            Effect.ensuring(cleanup()),
          )

          if (ctx.needsCompaction) return "compact"
          // MiMo 0.1.12 packages/opencode/src/session/processor.ts:854.
          if (ctx.textNgramRepeat) return "text-repeat"
          if (ctx.recoveryError) return "recover"
          if (ctx.blocked || ctx.assistantMessage.error) return "stop"
          return "continue"
        })
      })

      const replay = Effect.fn("SessionProcessor.replay")(function* (input: ReplayInput) {
        yield* Effect.logDebug("replay", { toolCalls: input.toolCalls.length, finish: input.finishReason })
        ctx.needsCompaction = false
        // F4b: a replay of buffered text is not a live stream; never cut on it.
        ctx.monitoring = false
        ctx.shouldBreak = (yield* config.get()).experimental?.continue_loop_on_deny !== true
        const ctrl = new AbortController()
        return yield* Effect.gen(function* () {
          yield* Effect.gen(function* () {
            ctx.currentText = undefined
            ctx.reasoningMap = {}
            yield* status.set(ctx.sessionID, { type: "busy" })
            // opencode/src/session/processor.ts:966 (constructed step-start event) vs StreamEvent union
            yield* handleEvent({ type: "step-start", index: 0 } as unknown as StreamEvent)
            const selectionNote = input.selection
              ? input.selection.unjudged
                ? `[max mode] no judgement, used candidate ${input.selection.winner + 1} of ${input.selection.total}`
                : `[max mode] selected candidate ${input.selection.winner + 1} of ${input.selection.total}`
              : undefined
            const reasoningText = [selectionNote, input.reasoning].filter(Boolean).join("\n\n")
            if (reasoningText) {
              const rid = "reasoning-replay"
              const backdatedStart = input.thinkingMs ? Date.now() - input.thinkingMs : undefined
              // opencode/src/session/processor.ts:979 (constructed reasoning-start event) vs StreamEvent union
              yield* handleEvent({
                type: "reasoning-start",
                id: rid,
                providerMetadata: input.reasoningMetadata,
                ...(backdatedStart ? { time: { start: backdatedStart } } : {}),
              } as unknown as StreamEvent)
              yield* handleEvent({
                type: "reasoning-delta",
                id: rid,
                text: reasoningText,
                providerMetadata: input.reasoningMetadata,
              } as unknown as StreamEvent)
              yield* handleEvent({
                type: "reasoning-end",
                id: rid,
                providerMetadata: input.reasoningMetadata,
              } as unknown as StreamEvent)
            }
            if (input.text) {
              const tid = "text-replay"
              yield* handleEvent({
                type: "text-start",
                id: tid,
                providerMetadata: input.textMetadata,
              } as unknown as StreamEvent)
              yield* handleEvent({
                type: "text-delta",
                id: tid,
                text: input.text,
                providerMetadata: input.textMetadata,
              } as unknown as StreamEvent)
              yield* handleEvent({
                type: "text-end",
                id: tid,
                providerMetadata: input.textMetadata,
              } as unknown as StreamEvent)
            }
            for (const call of input.toolCalls) {
              if (ctx.needsCompaction) break
              yield* executeToolCall({
                call,
                tools: input.tools,
                messages: input.messages,
                abortSignal: ctrl.signal,
              })
            }
            yield* handleEvent({
              type: "step-finish",
              index: 0,
              reason: input.finishReason,
              usage: input.usage ?? new Usage({}),
              providerMetadata: input.providerMetadata,
            } as unknown as StreamEvent)
            if (
              input.overhead &&
              (input.overhead.cost > 0 || input.overhead.tokensIn > 0 || input.overhead.tokensOut > 0)
            ) {
              ctx.assistantMessage.cost += input.overhead.cost
              yield* session.updateMessage(ctx.assistantMessage)
            }
          }).pipe(
            Effect.onInterrupt(() =>
              Effect.gen(function* () {
                aborted = true
                ctrl.abort()
                if (!ctx.assistantMessage.error) {
                  yield* halt(new DOMException(abortReason(ctx.sessionID), "AbortError"))
                }
              }),
            ),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) => Effect.fail(Cause.squash(cause)),
            ),
            Effect.catch(halt),
            Effect.ensuring(cleanup()),
          )
          if (ctx.needsCompaction) return "compact" as Result
          if (ctx.blocked || ctx.assistantMessage.error) return "stop" as Result
          return "continue" as Result
        })
      })

      return {
        get message() {
          return ctx.assistantMessage
        },
        updateToolCall,
        completeToolCall,
        process,
        replay,
        get recoveryError() {
          return ctx.recoveryError
        },
      } satisfies Handle
    })

    return Service.of({ create })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer.pipe(Layer.provide(Bus.layer)),
  deps: [
    Session.node,
    Config.node,
    Snapshot.node,
    Agent.node,
    LLM.node,
    Permission.node,
    Plugin.node,
    SessionSummary.node,
    SessionStatus.node,
    Image.node,
    EventV2Bridge.node,
    Database.node,
  ],
})

export * as SessionProcessor from "./processor"
