import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Session } from "./session"
import { SessionID, MessageID, PartID } from "./schema"
import { Provider } from "@/provider/provider"
import { MessageV2 } from "./message-v2"
import { Token } from "@/util/token"
import { SessionProcessor } from "./processor"
import { Agent } from "@/agent/agent"
import * as ModelValue from "./model-value"
import { Plugin } from "@/plugin"
import { Config } from "@/config/config"
import { NotFoundError } from "@/storage/storage"

import { Effect, Layer, Context, Cause, Exit, Option, Schema } from "effect"
import { NamedError } from "@opencode-ai/core/util/error"
import { InstanceState } from "@/effect/instance-state"
import { contextWindow, isOverflow as overflow, usable } from "./overflow"
import { serviceUse } from "@opencode-ai/core/effect/service-use"
import { EventV2Bridge } from "@/event-v2-bridge"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import {
  buildPrompt,
  retainVerbatim,
  mergePriorSummary,
  filesTouched,
  stripFilesTouched,
} from "@opencode-ai/core/session/compaction"
import { checkpointPath } from "@opencode-ai/core/session/checkpoint-paths"
import { Database as Storage, eq } from "@opencode-ai/core/storage"
import { asc } from "drizzle-orm"
import { SessionTable, TodoTable } from "@opencode-ai/core/session/session.sql"
import { EscapeTags } from "@opencode-ai/core/session/escape-tags"
import { recordPrunedBytes } from "@opencode-ai/core/session/prune-record"
import { Database } from "@opencode-ai/core/database/database"
import { writeAnchorTraceDb } from "@opencode-ai/core/session/anchor-trace"
import { SessionCompactionEvent } from "@opencode-ai/schema/session-compaction-event"
import { resetOnCompaction } from "@opencode-ai/cron/sentinel"

export const Event = SessionCompactionEvent

export class CompactionModelUnavailableError extends Schema.TaggedErrorClass<CompactionModelUnavailableError>()(
  "CompactionModelUnavailableError",
  { message: Schema.String },
) {}

export const PRUNE_MINIMUM = 20_000
export const PRUNE_PROTECT = 40_000
const TOOL_OUTPUT_MAX_CHARS = 2_000
const PRUNE_PROTECTED_TOOLS = ["skill"]
const MIN_PRESERVE_RECENT_TOKENS = 2_000
const MAX_PRESERVE_RECENT_TOKENS = 15_000
// Total wall cap across compaction attempts (including provider retries). A
// compaction that cannot finish inside it abandons the boundary instead of
// freezing the turn for hours.
export const COMPACTION_TIMEOUT_MS = 600_000
type Turn = {
  start: number
  end: number
  id: MessageID
}

type Tail = {
  start: number
  id: MessageID
}

type CompletedCompaction = {
  userIndex: number
  assistantIndex: number
  summary: string | undefined
}

const truncate = (value: string) =>
  value.length <= TOOL_OUTPUT_MAX_CHARS ? value : `${value.slice(0, TOOL_OUTPUT_MAX_CHARS)}\n[truncated]`

const serialize = (message: SessionV1.WithParts) => {
  if (message.info.role === "user") {
    // FORK_DELTA: synthetic reminder text is written by the fork's runtime, not
    // the user. Skip it so a reminder-only user turn never enters the summary
    // prompt as [User]; a message with only synthetic/ignored parts returns "".
    const text = message.parts
      .filter((part): part is SessionV1.TextPart => part.type === "text" && !part.ignored && !part.synthetic)
      .map((part) => part.text)
      .filter(Boolean)
      .join("\n")
    const files = message.parts.flatMap((part) =>
      part.type === "file" ? [`[Attached ${part.mime}: ${part.filename ?? "file"}]`] : [],
    )
    return [...(text ? [`[User]: ${text}`] : []), ...files].join("\n")
  }
  return message.parts
    .flatMap((part) => {
      if (part.type === "text") return part.text ? [`[Assistant]: ${part.text}`] : []
      if (part.type === "reasoning") return part.text ? [`[Assistant reasoning]: ${part.text}`] : []
      if (part.type !== "tool") return []
      const call = `[Assistant tool call]: ${part.tool}(${JSON.stringify(part.state.input)})`
      if (part.state.status === "completed") {
        const attachments = (part.state.attachments ?? []).map(
          (item) => `[Attached ${item.mime}: ${item.filename ?? "file"}]`,
        )
        const output = part.state.time.compacted
          ? MessageV2.clearedToolOutput(part.state.output)
          : truncate([part.state.output, ...attachments].join("\n"))
        return [call, `[Tool result]: ${output}`]
      }
      if (part.state.status === "error") return [call, `[Tool error]: ${part.state.error}`]
      return [call]
    })
    .join("\n")
}

function summaryText(message: SessionV1.WithParts) {
  const text = message.parts
    .filter((part): part is SessionV1.TextPart => part.type === "text")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n")
    .trim()
  return text || undefined
}

function completedCompactions(messages: SessionV1.WithParts[]) {
  const users = new Map<MessageID, number>()
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    if (!msg.parts.some((part) => part.type === "compaction")) continue
    users.set(msg.info.id, i)
  }

  return messages.flatMap((msg, assistantIndex): CompletedCompaction[] => {
    if (msg.info.role !== "assistant") return []
    if (!msg.info.summary || !msg.info.finish || msg.info.error) return []
    const userIndex = users.get(msg.info.parentID)
    if (userIndex === undefined) return []
    return [{ userIndex, assistantIndex, summary: summaryText(msg) }]
  })
}

function preserveRecentBudget(input: { cfg: ConfigV1.Info; model: Provider.Model }) {
  return (
    input.cfg.compaction?.preserve_recent_tokens ??
    Math.min(MAX_PRESERVE_RECENT_TOKENS, Math.max(MIN_PRESERVE_RECENT_TOKENS, Math.floor(usable(input) * 0.25)))
  )
}

function turns(messages: SessionV1.WithParts[]) {
  const result: Turn[] = []
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    if (msg.info.role !== "user") continue
    if (msg.parts.some((part) => part.type === "compaction")) continue
    result.push({
      start: i,
      end: messages.length,
      id: msg.info.id,
    })
  }
  for (let i = 0; i < result.length - 1; i++) {
    result[i].end = result[i + 1].start
  }
  return result
}

function splitTurn(input: {
  messages: SessionV1.WithParts[]
  turn: Turn
  model: Provider.Model
  budget: number
  estimate: (input: { messages: SessionV1.WithParts[]; model: Provider.Model }) => Effect.Effect<number>
}) {
  return Effect.gen(function* () {
    if (input.budget <= 0) return undefined
    if (input.turn.end - input.turn.start <= 1) return undefined
    for (let start = input.turn.start + 1; start < input.turn.end; start++) {
      const size = yield* input.estimate({
        messages: input.messages.slice(start, input.turn.end),
        model: input.model,
      })
      if (size > input.budget) continue
      return {
        start,
        id: input.messages[start]!.info.id,
      } satisfies Tail
    }
    return undefined
  })
}

// Hordecode G1: whether the newest assistant reply before `parentID` hit the provider's context
// limit. processor.ts sets `compact` from two places: a provider ContextOverflowError (the reply
// keeps no finish reason, or carries the error when auto compaction is off) and the local
// isOverflow threshold at finish-step (the reply has a finish reason and no error). Unknown shapes
// keep the provider wording.
export function providerOverflowed(messages: SessionV1.WithParts[], parentID: string): boolean {
  const end = messages.findLastIndex((m) => m.info.id === parentID)
  for (let i = (end < 0 ? messages.length : end) - 1; i >= 0; i--) {
    const info = messages[i]!.info
    if (info.role !== "assistant") continue
    const reply = info as SessionV1.Assistant
    return reply.error?.name === "ContextOverflowError" || !reply.finish
  }
  return true
}

export function conversationHadMedia(messages: SessionV1.WithParts[]): boolean {
  return messages.some((m) => m.parts.some((p) => p.type === "file" && MessageV2.isMedia(p.mime)))
}

// True when the work before the compaction message was still open: a prompt nobody answered yet, or a
// step that ended with tool calls. opencode 1.19.6 and MiMo 0.1.12 end the loop after a manual
// compaction in that state, so a queued prompt stayed unanswered and a running task stopped silently.
export function workLeftOpen(messages: SessionV1.WithParts[], parentID: MessageID): boolean {
  const end = messages.findLastIndex((m) => m.info.id === parentID)
  if (end <= 0) return false
  const last = messages[end - 1]
  if (last.info.role === "user")
    return !last.parts.some((p) => p.type === "compaction") && MessageV2.hasSubstantiveContent(last.parts)
  return last.info.finish === "tool-calls" && !last.info.error
}

// Builds the synthetic auto-compaction follow-up message shown to the user after
// a native compaction. The overflow branch must only attribute the size limit to
// media attachments when the compacted conversation actually contained media --
// otherwise it fabricates a cause that never occurred (fabrication). Pre-existing
// upstream bug: compaction.ts:465 unconditionally
// claims "large media attachments" on every overflow, ported verbatim to fork.
// Hordecode G1: `overflow` is also set when the local threshold (compaction.max_context or the
// usable window, processor isOverflow) fired before any provider error. Only a provider
// ContextOverflowError may be called a provider size limit; departs from opencode 1.19.6
// compaction.ts buildCompactContinueText, which has the single provider wording.
// `configuredLimit` covers the threshold sites that compact before the step overflows
// (prompt.ts token-threshold check, no overflow flag): when compaction.max_context is in effect
// for the session model, the follow-up names that threshold instead of the bare continue text.
export function buildCompactContinueText(input: {
  overflow: boolean
  hadMedia: boolean
  providerLimit?: boolean
  configuredLimit?: boolean
}): string {
  const mediaNotice = !input.overflow && input.configuredLimit
    ? "The conversation reached the configured context threshold and was compacted to keep working within it.\n\n"
    : input.overflow
    ? input.providerLimit === false
      ? input.configuredLimit
        ? "The conversation reached the configured context threshold and was compacted to keep working within it.\n\n"
        : ""
      : input.hadMedia
      ? "The previous request exceeded the provider's size limit due to large media attachments. The conversation was compacted and media files were removed from context. If the user was asking about attached images or files, explain that the attachments were too large to process and suggest they try again with smaller or fewer files.\n\n"
      : "The previous request exceeded the provider's size limit. The conversation was compacted to fit within the context window.\n\n"
    : ""
  return mediaNotice + "Continue if you have next steps, or stop and ask for clarification if you are unsure how to proceed."
}

export interface Interface {
  readonly isOverflow: (input: {
    tokens: SessionV1.Assistant["tokens"]
    model: Provider.Model
  }) => Effect.Effect<boolean>
  readonly prune: (input: { sessionID: SessionID; agentID?: string }) => Effect.Effect<void>
  readonly process: (input: {
    parentID: MessageID
    messages: SessionV1.WithParts[]
    sessionID: SessionID
    auto: boolean
    overflow?: boolean
    agentID?: string
  }) => Effect.Effect<SessionProcessor.Result>
  readonly create: (input: {
    sessionID: SessionID
    agent: string
    model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
    auto: boolean
    overflow?: boolean
    agentID?: string
  }) => Effect.Effect<void>
}

/**
 * The summary covers only the older part of the conversation, so work that was finished in the kept part could be written
 * down as open. Only finished items are given: an item that is still open in the list is often just not ticked off.
 */
export function finishedTodos(todos: readonly { content: string; status: string }[]) {
  const done = todos.filter((item) => item.status === "completed" || item.status === "cancelled").slice(-FINISHED_TODOS_MAX)
  if (done.length === 0) return ""
  return [
    "Recorded in the todo list as finished by now. Do not list these as open, active or next work:",
    ...done.map((item) => `- [${item.status}] ${EscapeTags.closing(item.content.replace(/\s+/g, " ").slice(0, 200))}`),
  ].join("\n")
}

const FINISHED_TODOS_MAX = 40

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionCompaction") {}

export const use = serviceUse(Service)

const readCheckpointForCompaction = (sessionID: SessionID) =>
  Effect.tryPromise(async () => {
    const row = Storage.use((db) =>
      db
        .select({ last: SessionTable.last_checkpoint_message_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get(),
    )
    if (!row?.last) return undefined
    const file = Bun.file(checkpointPath(sessionID))
    if (!(await file.exists())) return undefined
    const text = (await file.text()).trim()
    return text.length > 0 ? text : undefined
  }).pipe(Effect.catch(() => Effect.succeed(undefined)))

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const session = yield* Session.Service
    const agents = yield* Agent.Service
    const plugin = yield* Plugin.Service
    const processors = yield* SessionProcessor.Service
    const provider = yield* Provider.Service
    const events = yield* EventV2Bridge.Service
    // Capture the session DB at checkpoint point for layer construction so processCompaction stays R=never (no Database.Service
    // ripple into Interface.process). anchor_trace is NOT gated by
    // memory.disable_write -- RAG-OFF
    // does not defeat the anchor.
    const database = yield* Database.Service

    const isOverflow = Effect.fn("SessionCompaction.isOverflow")(function* (input: {
      tokens: SessionV1.Assistant["tokens"]
      model: Provider.Model
    }) {
      return overflow({
        cfg: yield* config.get(),
        tokens: input.tokens,
        model: input.model,
      })
    })

    const estimate = Effect.fn("SessionCompaction.estimate")(function* (input: {
      messages: SessionV1.WithParts[]
      model: Provider.Model
    }) {
      const msgs = yield* MessageV2.toModelMessagesEffect(input.messages, input.model)
      return Token.estimate(JSON.stringify(msgs))
    })

    const select = Effect.fn("SessionCompaction.select")(function* (input: {
      messages: SessionV1.WithParts[]
      cfg: ConfigV1.Info
      model: Provider.Model
    }) {
      const limit = input.cfg.compaction?.tail_turns
      if (limit !== undefined && limit <= 0) return { head: input.messages, tail_start_id: undefined }
      const budget = preserveRecentBudget({ cfg: input.cfg, model: input.model })
      const all = turns(input.messages)
      if (!all.length) return { head: input.messages, tail_start_id: undefined }
      const recent = limit === undefined ? all : all.slice(-limit)

      let total = 0
      let keep: Tail | undefined
      for (let i = recent.length - 1; i >= 0; i--) {
        const turn = recent[i]!
        // estimate lazily so cost stays proportional to the retained tail, not the whole session
        const size = yield* estimate({
          messages: input.messages.slice(turn.start, turn.end),
          model: input.model,
        })
        if (total + size <= budget) {
          total += size
          keep = { start: turn.start, id: turn.id }
          continue
        }
        const remaining = budget - total
        const split = yield* splitTurn({
          messages: input.messages,
          turn,
          model: input.model,
          budget: remaining,
          estimate,
        })
        if (split) keep = split
        else if (!keep) {
          yield* Effect.logInfo("tail fallback", { budget, size, total })
        }
        break
      }

      if (!keep || keep.start === 0) return { head: input.messages, tail_start_id: undefined }
      return {
        head: input.messages.slice(0, keep.start),
        tail_start_id: keep.id,
      }
    })

    // goes backwards through parts until there are PRUNE_PROTECT tokens worth of tool
    // calls, then erases output of older tool calls to free context space.
    // Scoped to (sessionID, agentID): when agentID is set, filters to that supervisor's
    // messages — main-agent messages stay untouched.
    const prune = Effect.fn("SessionCompaction.prune")(function* (input: { sessionID: SessionID; agentID?: string }) {
      const cfg = yield* config.get()
      if (!cfg.compaction?.prune) return
      yield* Effect.logInfo("pruning", { agentID: input.agentID ?? "main" })

      // MiMo 0.1.12 packages/opencode/src/session/compaction.ts:190 filters to the prune target's agent slice.
      const msgs = yield* MessageV2.filterCompactedEffect(input.sessionID, { agentID: input.agentID }).pipe(
        Effect.provideService(Database.Service, database),
        Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed(undefined)),
      )
      if (!msgs) return

      let total = 0
      let pruned = 0
      const toPrune: SessionV1.ToolPart[] = []
      let turns = 0

      loop: for (let msgIndex = msgs.length - 1; msgIndex >= 0; msgIndex--) {
        const msg = msgs[msgIndex]
        if (msg.info.role === "user") turns++
        if (turns < 2) continue
        if (msg.info.role === "assistant" && msg.info.summary) break loop
        for (let partIndex = msg.parts.length - 1; partIndex >= 0; partIndex--) {
          const part = msg.parts[partIndex]
          if (part.type !== "tool") continue
          if (part.state.status !== "completed") continue
          if (PRUNE_PROTECTED_TOOLS.includes(part.tool)) continue
          if (part.state.time.compacted) break loop
          const estimate = Token.estimate(part.state.output)
          total += estimate
          if (total > PRUNE_PROTECT) {
            pruned += estimate
            toPrune.push(part)
          }
        }
      }

      yield* Effect.logInfo("found", { pruned, total })
      if (pruned > PRUNE_MINIMUM) {
        let cleared = 0
        let bytes = 0
        for (const part of toPrune) {
          if (part.state.status === "completed") {
            // Fork: the pruned part keeps its original output size in the
            // metadata, so the effect of a prune pass is measurable from the
            // stored data. Upstream opencode-1.19.6
            // packages/opencode/src/session/compaction.ts:273-317 logs parts and
            // bytes only.
            bytes += recordPrunedBytes(part.state)
            part.state.time.compacted = Date.now()
            yield* session.updatePart(part)
            cleared += 1
          }
        }
        yield* Effect.logInfo("pruned", {
          sessionID: input.sessionID,
          parts: cleared,
          bytes,
          tokens: pruned,
        })
      }
    })

    // A failed compaction leaves no boundary. `rollback` covers the outcomes the step decides
    // itself; this covers every other exit (typed failure, defect, interruption) that happens
    // before the projection is written. Hordecode own design
    // (MiMo v0.1.11/v0.1.12 have no abandon; upstream opencode has no counterpart).
    const abandon = Effect.fnUntraced(function* (
      input: { parentID: MessageID; sessionID: SessionID },
      progress: { boundary: boolean; summary?: SessionV1.Assistant },
      cause: Cause.Cause<unknown>,
    ) {
      if (!progress.boundary) return
      const summary = progress.summary
      if (summary && !summary.error) {
        const squashed = Cause.squash(cause)
        summary.error = Cause.hasInterruptsOnly(cause)
          ? new SessionV1.AbortedError({ message: "Compaction was interrupted" }).toObject()
          : new NamedError.Unknown({
              message: `Compaction failed: ${squashed instanceof Error ? squashed.message : String(squashed)}`,
            }).toObject()
        summary.finish = "error"
        summary.time.completed ??= Date.now()
        yield* session.updateMessage(summary)
      }
      yield* session.removeMessage({ sessionID: input.sessionID, messageID: input.parentID })
    })

    const processCompactionInner = Effect.fn("SessionCompaction.processInner")(function* (
      input: {
        parentID: MessageID
        messages: SessionV1.WithParts[]
        sessionID: SessionID
        auto: boolean
        overflow?: boolean
        agentID?: string
      },
      onProgress: (progress: { boundary: boolean; summary?: SessionV1.Assistant }) => void,
    ) {
      const parentIdx = input.messages.findLastIndex((m) => m.info.id === input.parentID)
      const parent = parentIdx >= 0 ? input.messages[parentIdx] : undefined
      if (!parent || parent.info.role !== "user") {
        throw new Error(`Compaction parent must be a user message: ${input.parentID}`)
      }
      const userMessage = parent.info
      const compactionPart = parent.parts.find((part): part is SessionV1.CompactionPart => part.type === "compaction")
      // Progress marker for the abandon path below. `summary` is filled once the assistant
      // summary message exists; `boundary` is true when this call compacts an existing boundary.
      const progress: { boundary: boolean; summary?: SessionV1.Assistant } = { boundary: compactionPart !== undefined }
      onProgress(progress)

      const boundaryIdx = input.messages.findLastIndex(
        (m, i) => i < parentIdx && m.info.role === "user" && m.parts.some((p) => p.type === "compaction"),
      )
      const scoped = boundaryIdx >= 0 ? input.messages.slice(boundaryIdx) : input.messages

      let messages = scoped
      let replay:
        | {
            info: SessionV1.User
            parts: SessionV1.Part[]
          }
        | undefined
      if (input.overflow) {
        const idx = scoped.findIndex((m) => m.info.id === input.parentID)
        for (let i = idx - 1; i >= 0; i--) {
          const msg = scoped[i]
          if (msg.info.role === "user" && !msg.parts.some((p) => p.type === "compaction")) {
            replay = { info: msg.info, parts: msg.parts }
            messages = scoped.slice(0, i)
            break
          }
        }
        const hasContent =
          replay && messages.some((m) => m.info.role === "user" && !m.parts.some((p) => p.type === "compaction"))
        if (!hasContent) {
          replay = undefined
          messages = scoped
        }
      }

      const agent = yield* agents.get("compaction")
      const agentMdl = yield* ModelValue.agentModel(provider, agent)
      const model = yield* (
        agentMdl
          ? provider.getModel(agentMdl.providerID, agentMdl.modelID)
          : provider.getModel(userMessage.model.providerID, userMessage.model.modelID)
      ).pipe(
        Effect.catchCause((cause) => {
          const error = Cause.squash(cause)
          return Effect.fail(
            new CompactionModelUnavailableError({
              message: error instanceof Error ? error.message : String(error),
            }),
          )
        }),
      )
      const cfg = yield* config.get()
      // FIX-8: pass the FULL pre-boundary list to select, not the boundary-scoped
      // `messages`. The L2 prior/hidden summary filter still drops the prior summary
      // (via `hidden` below), but `keep` (and any turns before the boundary) remain
      // reachable so `tail_start_id` is anchored correctly instead of collapsing to
      // undefined.
      const history = compactionPart && input.messages.at(-1)?.info.id === input.parentID ? input.messages.slice(0, -1) : input.messages
      const prior = completedCompactions(history)
      const hidden = new Set(prior.flatMap((item) => [item.userIndex, item.assistantIndex]))
      // A main-session compaction also gets checkpoint.md as prior
      // state when a writer has rewritten it (the watermark is set); the
      // bootstrap template alone is not state.
      const checkpointText =
        input.agentID === undefined || input.agentID === "main"
          ? yield* readCheckpointForCompaction(input.sessionID)
          : undefined
      const previousSummary = mergePriorSummary({
        previousSummary: stripFilesTouched(prior.at(-1)?.summary),
        checkpoint: checkpointText,
      })
      if (checkpointText)
        yield* Effect.logInfo("compaction uses checkpoint.md as prior state", {
          "session.id": input.sessionID,
          chars: checkpointText.length,
        })
      const selected = yield* select({
        messages: history.filter((_, index) => !hidden.has(index)),
        cfg,
        model,
      })
      // Allow plugins to inject context or replace compaction prompt.
      const compacting = yield* plugin.trigger(
        "experimental.session.compacting",
        { sessionID: input.sessionID },
        { context: [], prompt: undefined },
      )
      const msgs = structuredClone(selected.head)
      yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })
      const conversation = msgs.map(serialize).filter(Boolean).join("\n\n")
      const finished = finishedTodos(
        yield* database.db
          .select({ content: TodoTable.content, status: TodoTable.status })
          .from(TodoTable)
          .where(eq(TodoTable.session_id, input.sessionID))
          .orderBy(asc(TodoTable.position))
          .all()
          .pipe(Effect.orElseSucceed(() => [])),
      )
      // anchor = session state pointer; verbatim = high-signal lines scored by core retainVerbatim.
      const nextPrompt =
        compacting.prompt ??
        [
          buildPrompt({
            previousSummary,
            context: [conversation],
            anchor: `session:${input.sessionID}`,
            verbatim: retainVerbatim(msgs.map(serialize).filter((x): x is string => Boolean(x))),
          }),
          finished,
          ...compacting.context,
        ]
          .filter(Boolean)
          .join("\n\n")
      // Non-blocking anchor_trace write before the compaction LLM call; mirrors the core default hook.
      yield* writeAnchorTraceDb(database.db, { sessionID: input.sessionID, source: "hook" }).pipe(
        Effect.catchCause(() => Effect.void),
      )
      const ctx = yield* InstanceState.context
      const msg: SessionV1.Assistant = {
        id: MessageID.ascending(),
        role: "assistant",
        parentID: input.parentID,
        sessionID: input.sessionID,
        mode: "compaction",
        agent: "compaction",
        variant: userMessage.model.variant,
        summary: true,
        path: {
          cwd: ctx.directory,
          root: ctx.worktree,
        },
        cost: 0,
        tokens: {
          output: 0,
          input: 0,
          reasoning: 0,
          cache: { read: 0, write: 0 },
        },
        modelID: model.id,
        providerID: model.providerID,
        time: {
          created: Date.now(),
        },
      }
      yield* session.updateMessage(msg)
      progress.summary = msg
      const processor = yield* processors.create({
        assistantMessage: msg,
        sessionID: input.sessionID,
        model,
      })
      // A user abort, thrown defect or process exit here otherwise leaves the boundary user
      // message and a half-written summary behind. Cleanup runs uninterruptible so the abort
      // that triggered it cannot cancel the cleanup itself.
      const result = yield* processor
        .process({
          user: userMessage,
          agent,
          sessionID: input.sessionID,
          tools: {},
          system: [],
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: [
                    nextPrompt,
                    ...(compacting.prompt ? ["The following is the conversation history:", conversation] : []),
                  ]
                    .filter(Boolean)
                    .join("\n\n"),
                },
              ],
            },
          ],
          model,
        })

      // Hordecode own design (MiMo v0.1.11/v0.1.12 have no rollback;
      // upstream opencode has no counterpart). A boundary whose summary did not land must go:
      // filterCompacted cuts the history at a boundary whose summary finished without error, even an empty one.
      const rollback = Effect.fn("SessionCompaction.rollback")(function* (message: string) {
        if (!processor.message.error) {
          processor.message.error = new NamedError.Unknown({ message }).toObject()
          processor.message.finish = "error"
          yield* session.updateMessage(processor.message)
        }
        yield* session.removeMessage({ sessionID: input.sessionID, messageID: input.parentID })
        return "stop" as const
      })

      if (result === "compact") {
        processor.message.error = new SessionV1.ContextOverflowError({
          message: replay
            ? "Conversation history too large to compact - exceeds model context limit"
            : "Session too large to compact - context exceeds model limit even after stripping media",
        }).toObject()
        processor.message.finish = "error"
        yield* session.updateMessage(processor.message)
        return yield* rollback("Compaction exceeded the model context limit")
      }

      if (result === "stop") return yield* rollback("Compaction failed before producing a summary")
      if (!(yield* MessageV2.parts(msg.id).pipe(Effect.provideService(Database.Service, database))).some((part) => part.type === "text" && part.text.trim().length > 0))
        return yield* rollback("Compaction produced no usable summary")

      // Last files read or edited before the summary (MiMo 0.1.18
      // buildFileManifest, 5 paths), appended to the summary message.
      const manifest = filesTouched(history, ctx.worktree)
      if (manifest)
        yield* session.updatePart({
          id: PartID.ascending(),
          messageID: msg.id,
          sessionID: input.sessionID,
          type: "text",
          text: manifest,
        })

      if (compactionPart && selected.tail_start_id && compactionPart.tail_start_id !== selected.tail_start_id) {
        yield* session.updatePart({
          ...compactionPart,
          tail_start_id: selected.tail_start_id,
        })
      }

      // opencode 1.19.6 compaction.ts:468,501,519 and MiMo 0.1.12/v0.1.11
      // compaction.ts:406,440,456 inject the continuation unconditionally. A real prompt
      // saved while the summary was running is newer than the compaction parent and would
      // be starved by the synthetic turn, so leave that prompt to the loop.
      const newerPrompt = (yield* session.messages({ sessionID: input.sessionID })).some(
        (m) =>
          m.info.role === "user" &&
          m.info.id !== input.parentID &&
          (m.info.time.created > userMessage.time.created ||
            (m.info.time.created === userMessage.time.created && m.info.id > input.parentID)) &&
          !m.parts.some((p) => p.type === "text" && p.synthetic) &&
          MessageV2.hasSubstantiveContent(m.parts),
      )
      if (result === "continue" && input.auto && !newerPrompt) {
        // One follow-up text for both branches below. The replay branch can copy an
        // earlier synthetic follow-up (the newest user turn), whose old text must not stand in
        // for this compaction's cause.
        const sessionModel = yield* provider
          .getModel(userMessage.model.providerID, userMessage.model.modelID)
          .pipe(Effect.option)
        const continueText = buildCompactContinueText({
          overflow: input.overflow === true,
          hadMedia: conversationHadMedia(messages),
          providerLimit: providerOverflowed(input.messages, input.parentID),
          configuredLimit:
            Option.isSome(sessionModel) &&
            contextWindow({ cfg: cfg as never, model: sessionModel.value as never }).source === "config",
        })
        if (replay) {
          const original = replay.info
          const replayMsg = yield* session.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID: input.sessionID,
            time: { created: Date.now() },
            agent: original.agent,
            model: original.model,
            format: original.format,
            tools: original.tools,
            system: original.system,
          })
          for (const part of replay.parts) {
            if (part.type === "compaction") continue
            // I1: the replayed user turn keeps its own parts, media included.
            // A file part must reach the continuation request as a file part:
            // the provider transform is the single place that degrades media
            // when the model cannot read it (unsupportedParts), and it runs on
            // every request path, so substituting here would silently lose the
            // attachment without consulting the model. FORK_DELTA provenance:
            // MiMo bf0563dd keeps media parts in this replay loop; the fork's
            // references still substitute (opencode 1.19.3
            // packages/opencode/src/session/compaction.ts:486, MiMo 0.1.11/0.1.12
            // packages/opencode/src/session/compaction.ts:425).
            const followUp =
              part.type === "text" && part.synthetic === true && part.metadata?.compaction_continue === true
            yield* session.updatePart({
              ...(followUp ? { ...part, text: continueText, time: { start: Date.now(), end: Date.now() } } : part),
              id: PartID.ascending(),
              messageID: replayMsg.id,
              sessionID: input.sessionID,
            })
          }
        }

        if (!replay) {
          const info = yield* provider.getProvider(userMessage.model.providerID)
          if (
            (yield* plugin.trigger(
              "experimental.compaction.autocontinue",
              {
                sessionID: input.sessionID,
                agent: userMessage.agent,
                model: yield* provider
                  .getModel(userMessage.model.providerID, userMessage.model.modelID)
                  .pipe(Effect.orDie),
                provider: {
                  source: info.source,
                  info,
                  options: info.options,
                },
                message: userMessage,
                overflow: input.overflow === true,
              },
              { enabled: true },
            )).enabled
          ) {
            const continueMsg = yield* session.updateMessage({
              id: MessageID.ascending(),
              role: "user",
              sessionID: input.sessionID,
              time: { created: Date.now() },
              agent: userMessage.agent,
              model: userMessage.model,
            })
            const text = continueText
            yield* session.updatePart({
              id: PartID.ascending(),
              messageID: continueMsg.id,
              sessionID: input.sessionID,
              type: "text",
              // Internal marker for auto-compaction followups so provider plugins
              // can distinguish them from manual post-compaction user prompts.
              // This is not a stable plugin contract and may change or disappear.
              metadata: { compaction_continue: true },
              synthetic: true,
              text,
              time: {
                start: Date.now(),
                end: Date.now(),
              },
            })
          }
        }
      }

      if (processor.message.error) return "stop"
      if (result === "continue") {
        yield* events.publish(Event.Compacted, { sessionID: input.sessionID })
        yield* Effect.sync(() => resetOnCompaction(input.sessionID))
      }
      return result
    })

    const processCompaction = Effect.fn("SessionCompaction.process")(function* (input: {
      parentID: MessageID
      messages: SessionV1.WithParts[]
      sessionID: SessionID
      auto: boolean
      overflow?: boolean
      agentID?: string
    }) {
      let progress: { boundary: boolean; summary?: SessionV1.Assistant } | undefined
      const timeoutMs = (yield* config.get()).compaction?.timeoutMs ?? COMPACTION_TIMEOUT_MS
      const exit = yield* Effect.exit(
        processCompactionInner(input, (value) => {
          progress = value
        }).pipe(
          Effect.timeout(timeoutMs),
          // Every failure path, including model resolution before a summary exists,
          // must abandon the boundary so it never stays half-written.
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) || !progress || !progress.boundary
              ? Effect.void
              : abandon(input, progress, exit.cause).pipe(
                  Effect.uninterruptible,
                  Effect.catchCause((cleanup) =>
                    Effect.logError("compaction cleanup failed", {
                      sessionID: input.sessionID,
                      boundary: input.parentID,
                      cause: Cause.pretty(cleanup),
                    }),
                  ),
                ),
          ),
        ),
      )
      if (Exit.isSuccess(exit)) return exit.value
      const squashed = Cause.squash(exit.cause)
      const tag =
        typeof squashed === "object" && squashed !== null && "_tag" in squashed
          ? String((squashed as { _tag: unknown })._tag)
          : ""
      const beforeSummary = progress !== undefined && progress.summary === undefined
      if (
        tag === "TimeoutError" ||
        tag === "ProviderModelNotFoundError" ||
        tag === "CompactionModelUnavailableError" ||
        beforeSummary
      ) {
        const reason =
          tag === "TimeoutError"
            ? `timed out after ${Math.round(timeoutMs / 1000)}s`
            : `${tag === "ProviderModelNotFoundError" || tag === "CompactionModelUnavailableError" ? "compaction model unavailable" : "setup failed"} (${squashed instanceof Error ? squashed.message : String(squashed)})`
        yield* Effect.logWarning("compaction failed", { sessionID: input.sessionID, reason })
        yield* events
          .publish(Session.Event.Error, {
            sessionID: input.sessionID,
            error: new NamedError.Unknown({
              message: `Compaction failed: ${reason}. Session boundary restored; retry or switch model.`,
            }).toObject(),
          })
          .pipe(Effect.ignore)
        return "stop" as const
      }
      return yield* Effect.failCause(exit.cause).pipe(Effect.orDie)
    })

    const create = Effect.fn("SessionCompaction.create")(function* (input: {
      sessionID: SessionID
      agent: string
      model: { providerID: ProviderV2.ID; modelID: ModelV2.ID }
      auto: boolean
      overflow?: boolean
    }) {
      const msg = yield* session.updateMessage({
        id: MessageID.ascending(),
        role: "user",
        model: input.model,
        sessionID: input.sessionID,
        agent: input.agent,
        time: { created: Date.now() },
      })
      yield* session.updatePart({
        id: PartID.ascending(),
        messageID: msg.id,
        sessionID: msg.sessionID,
        type: "compaction",
        auto: input.auto,
        overflow: input.overflow,
      })
    })

    return Service.of({
      isOverflow,
      prune,
      process: processCompaction,
      create,
    })
  }),
)

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    Config.node,
    Session.node,
    Agent.node,
    Plugin.node,
    SessionProcessor.node,
    Provider.node,
    EventV2Bridge.node,
    Database.node,
  ],
})

export * as SessionCompaction from "./compaction"
