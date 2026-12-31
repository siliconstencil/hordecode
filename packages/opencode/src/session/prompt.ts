import { abortReason } from "./stop-reason"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { lastTypedAt, recapTimeoutLine, timedOutAfter } from "./ask-timeout-note"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import path from "path"
import fs from "fs/promises"
import { SessionV1 } from "@opencode-ai/core/v1/session"
// MiMo 0.1.12 packages/opencode/src/session/prompt.ts:56-57 (n-gram recovery texts).
import { TEXT_NGRAM_MAX_RECOVERY } from "@opencode-ai/core/session/prompt/text-ngram-detection"
import { ngramRecoveryText } from "./text-ngram-recovery"
import os from "os"
import { SessionID, MessageID, PartID } from "./schema"
import { MessageV2 } from "./message-v2"
import { SessionRevert } from "./revert"
import { Session } from "./session"
import { Agent } from "../agent/agent"
import { Skill } from "@/skill"
import { Provider } from "@/provider/provider"

import { type Tool as AITool, tool, jsonSchema } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { SessionCompaction, workLeftOpen } from "./compaction"
import * as ModelValue from "./model-value"
import * as Advisor from "./advisor/hook"
import * as AdvisorRun from "./advisor/run"
import * as LoopGuard from "./loop-guard"
// F4: detector for a stop that ended without the tool call it was making.
import {
  FRAGMENT_MAX,
  degenerateStep,
  isLostCall,
  isToolMarkupFragment,
  type DegenerateKind,
} from "./degenerate-step"
import { createTurnProgress, NO_PROGRESS_LIMIT } from "./turn-progress"
import { CompactionGuard } from "./compaction-guard"
import { SystemPrompt } from "./system"
import { Instruction } from "./instruction"
import { Plugin } from "../plugin"
import { MAX_STEPS_PROMPT } from "@opencode-ai/core/session/runner/max-steps"
import { resolveStepLimit, STEP_LIMIT_CEILING } from "@opencode-ai/core/session/step-budget"
import { resolveInvalidOutputPolicy } from "@opencode-ai/agent/config"
import { applyHarnessInjection } from "@opencode-ai/core/session/harness-injection"
import * as MaxMode from "./max-mode"
import { judgeGoal } from "./goal-judge"
import { ToolRegistry } from "@/tool/registry"
import { MCP } from "../mcp"
import { LSP } from "@/lsp/lsp"
import { ulid } from "ulid"
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import * as Stream from "effect/Stream"
import { Command } from "../command"
import { pathToFileURL, fileURLToPath } from "url"
import { Config } from "@/config/config"
// K6: prompt shell paths use the same trust rule as tool/shell.ts.
import { TrustGate } from "@/project/trust-gate"
import { isMemoryWriteEnabled } from "@/memory/write-gate"
import { memoryPath, metaDir, projectMemoryKey, checkpointPath } from "@opencode-ai/core/session/checkpoint-paths"
import { Global } from "@opencode-ai/core/global"
import { memoryInstructions } from "./memory-instructions"
import { memoryTurnReminder, mergeMemoryCues, renderMemoryReminder } from "./memory-teaching"
import { SYSTEM_SPAWNED_AGENT_TYPES } from "../agent/config"
import { resolveInvocationStyle } from "@/tool/invocation-style"
import {
  memoryEnforceFlags,
  subagentPackText,
  SUBAGENT_PACK_MARKER,
  memoryGate,
  projectMemoryDigest,
  recallReminderText,
  shouldInjectStartMemory,
  pinnedRulesText,
  PIN_MARKER,
  windowTarget,
} from "./memory-enforce"
import { observeTraces, recordTraces } from "./memory-traces"
import { buildDreamScope } from "@opencode-ai/core/session/dream-scope"
import { Memory } from "@opencode-ai/memory"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { TaskGate, MAX_TASK_GATE_MAIN_REACT } from "@opencode-ai/task/gate"
import { TaskGateState } from "@opencode-ai/task/gate-state"
import { TaskContract, ContractUpdated } from "@opencode-ai/task"
// FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:27-35 (import block)
import * as ContractGate from "./contract/gate"
import * as ContractCommand from "./contract/command"
import * as Budget from "./budget"
import { spendCapRef } from "@opencode-ai/core/session/spend-cap-state"
import { Question } from "../question"
import { ConfigMarkdown } from "@/config/markdown"
import { SessionSummary } from "./summary"
import { NamedError, errorMessage } from "@opencode-ai/core/util/error"
import { SessionProcessor } from "./processor"
import { Tool } from "@/tool/tool"
import { Permission } from "@/permission"
import { SessionStatus } from "./status"
import { sweepOrphanAssistants, sweepOrphanToolParts } from "./orphan-sweep"
import { wrapSteeredUserMessages } from "./steer-wrap"
import { LLM } from "./llm"
import { buildLLMRequestPrefix } from "./llm-request-prefix"
import { Shell } from "@opencode-ai/core/shell"
import { ShellID } from "@/tool/shell/id"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Truncate } from "@/tool/truncate"
import { Image } from "@/image/image"
import { decodeDataUrl } from "@opencode-ai/core/util/data-url"
import { Process } from "@/util/process"
import { Cause, Effect, Exit, Latch, Layer, Option, Scope, Context, Schema, Types } from "effect"
import { InstanceState } from "@/effect/instance-state"
import type { TaskPromptOps } from "@/tool/task"
import { SupervisorTool } from "@/tool/supervisor"
import { SessionRunState } from "./run-state"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Database } from "@opencode-ai/core/database/database"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { eq } from "drizzle-orm"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionReminders } from "./reminders"
import { NON_INTERACTIVE_ENV } from "@/tool/shell/noninteractive"
import { withoutCredentials } from "@opencode-ai/core/util/credential-env"
import { outputLengthAction, outputLengthReminder } from "./output-length"
import { structuredOutputAction } from "./structured-output-repair"
import {
  buildHintText,
  decideUncommittedHint,
  isWorkingTreeDirty,
  probeUncommittedGitStatus,
} from "./uncommitted-hint"
import { detectStreak, LOOP_STREAK_TRIGGER_COUNT, streakKey } from "./loop-streak"
import { textLoopReminder } from "./text-loop"
import {
  normalizeForLoopDetection,
  TEXT_LOOP_BUFFER_SIZE,
} from "@opencode-ai/core/session/prompt/text-loop-recovery"
import { OutputLengthError } from "./message-error"
import {
  loopStreakReminder,
  STRUCTURED_OUTPUT_REPAIR_REMINDER,
} from "@opencode-ai/core/session/prompt/reminder-texts"
import { SessionTools } from "./tools"
import * as DsmlSalvage from "./dsml-salvage"
import { LLMEvent } from "@opencode-ai/llm"
import { Goal } from "@opencode-ai/core/session/goal"
import { SessionCheckpoint, migrateProjectMemoryBestEffort } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import {
  contextTokens as overflowContextTokens,
  contextWindow as overflowContextWindow,
  usable as overflowUsable,
} from "@opencode-ai/core/session/overflow"
import { RebuildFreshness } from "./rebuild-freshness"
import { Token } from "@opencode-ai/core/util"
import { computeLastMessageInfo } from "@opencode-ai/core/session/last-message-info"
import { Service as CoreSessionService } from "@opencode-ai/core/session/session"
import type { Interface as CoreSessionInterface } from "@opencode-ai/core/session/session"
import {
  shouldAutoDream,
  shouldAutoDistill,
  DREAM_TASK,
  DISTILL_TASK,
  AUTO_DREAM_TITLE,
  AUTO_DISTILL_TITLE,
  AUTO_DREAM_RUNNING_TITLE,
  AUTO_DISTILL_RUNNING_TITLE,
  AUTO_DREAM_FAILED_TITLE,
  AUTO_DISTILL_FAILED_TITLE,
  isSystemSession,
} from "@opencode-ai/core/session/auto-dream"

const DREAM_TOKEN_CAP_DEFAULT = 200_000
const DREAM_WALL_MS_DEFAULT = 900_000
const DISTILL_TOKEN_CAP_DEFAULT = 200_000
const DISTILL_WALL_MS_DEFAULT = 900_000

export const TITLE_TIMEOUT_MS = 20_000
let titleTimeoutMs = TITLE_TIMEOUT_MS
export function __setTitleTimeoutMsForTest(ms: number) {
  titleTimeoutMs = ms
}
const titleInFlight = new Set<string>()
// Prompt suggestions ported from MiMo 0.1.18 packages/cli/src/session/prompt.ts:1384-1444 (predict).
export const PREDICT_TIMEOUT_MS = 20_000
let predictTimeoutMs = PREDICT_TIMEOUT_MS
export function __setPredictTimeoutMsForTest(ms: number) {
  predictTimeoutMs = ms
}
const PREDICT_INPUT_MAX_BYTES = 4 * 1024
const predictInFlight = new Set<string>()
export const PREDICT_SYSTEM = `You predict the next message the user is likely to send in this conversation after the assistant's last reply. Suggest a specific natural follow-up that fits this conversation and reply, written the way the user writes in the same language as the user. Never suggest irreversible or outward actions such as push, publish, release, deploy, delete, force, reset --hard, or sending messages. If there is no clear next step, output an empty string. Otherwise output only the suggested message with no preamble, no quotes, no explanation, and no markdown, under 100 characters.`
// Word-start match only, so "enforce", "kesilmis" or "sendika" are not dropped.
const BLOCKED_PREDICTION = /(?<![\p{L}\p{N}])(?:push|publish|release|deploy|delete|rm\s+-rf|force|reset\s+--hard|send|yay[\u0131i]nla|sil|g[o\u00f6]nder)/iu
const PREDICT_USER_MAX_CHARS = 300
const isTypedText = (part: SessionV1.Part): part is SessionV1.TextPart =>
  part.type === "text" && !part.synthetic && !part.ignored && part.text.trim().length > 0
function capPromptSuggestionContext(text: string) {
  const bytes = Buffer.from(text, "utf8")
  if (bytes.length <= PREDICT_INPUT_MAX_BYTES) return text
  return bytes.subarray(bytes.length - PREDICT_INPUT_MAX_BYTES).toString("utf8").replace(/^\uFFFD+/u, "")
}

// Local return recap generation helpers (no upstream equivalent in opencode 1.19.6 or MiMo 0.1.11/0.1.12).
export const RECAP_INPUT_MAX_BYTES = PREDICT_INPUT_MAX_BYTES
const recapInFlight = new Set<string>()
// Recap timeout scan bounds: tree depth (supervisor cap), sessions read, and rows walked.
const RECAP_MAX_DEPTH = 8
const RECAP_DESCENDANT_LIMIT = 50
const RECAP_SCAN_CAP = 2000
const predictCache = new Map<string, { lastActivity: number; prediction: string }>()
const recapCache = new Map<string, { lastActivity: number; recap: string }>()
export const RECAP_SYSTEM = `Summarize a coding session for a user returning after a gap. Write 1-3 short sentences covering the goal, what is done, and the next step. Use the same language as the last assistant message. Do not quote user prompts or instructions, do not mention file paths, do not use markdown, and do not start with "recap:". The saved state can be older than the recent messages: when they disagree, the recent messages win. Keep product, feature and tool names (peer, supervisor, checkpoint, task, workflow) untranslated. Output only the summary.`

// Checkpoint and last assistant reply are the only recap inputs; user instructions never enter the prompt.
export function recapPromptText(checkpoint: string | undefined, reply: string) {
  const kept: string[] = []
  let skip = false
  for (const raw of (checkpoint ?? "").split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith("### ")) {
      skip = line === "### Execution context"
      if (!skip) kept.push(line)
      continue
    }
    if (skip || !line) continue
    if (line.startsWith(">")) continue
    if (line === "(none yet)" || line === "(none)") continue
    if (line.startsWith("_") && line.endsWith("_")) continue
    kept.push(line)
  }
  const sections = kept.join("\n").trim()
  // Hordecode: a stale checkpoint outweighed the last reply; label both so the newer wins.
  const combined = [
    sections ? `Saved state (may be outdated):\n${sections}` : "",
    reply.trim() ? `Most recent assistant messages (newest last; these win over the saved state):\n${reply.trim()}` : "",
  ]
    .filter(Boolean)
    .join("\n\n")
  return capPromptSuggestionContext(combined)
}

function cleanRecap(text: string) {
  const stripped = text
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/^[\s\S]*?<\/think>/, "")
    .trim()
  const line = stripped
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/^recap:\s*/i, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
  if (!line) return ""
  return line.length > 800 ? line.slice(0, 797) + "..." : line
}

function stripRecapPrefix(text: string) {
  return text.replace(/^recap:\s*/i, "")
}
import { Bus } from "@opencode-ai/bus"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { BusNode, SupervisorRegistryNode, TaskRegistryNode, GoalNode, SessionCheckpointNode, SessionPruneNode } from "@/effect/shared-nodes"
// Settle the main supervisor row at primary turn end; MiMo 0.1.12 packages/opencode/src/session/prompt.ts:4422-4430 leaves it pending.
import { runTurn } from "@opencode-ai/supervisor/turn"
import { spawnRef } from "@opencode-ai/supervisor/spawn-ref"
import { sessionPromptRef, inboxServiceRef, defaultModelRef } from "@opencode-ai/inbox/inbox-ref"
import { peerDrainRef } from "@opencode-ai/core/session/peer-ref"
import { TuiEvent } from "@opencode-ai/cli/cmd/tui/event"
import { prefixCaptureRef } from "@opencode-ai/core/session/prefix-capture-ref"
import { parseDsmlToolCalls } from "@opencode-ai/core/session/dsml"
import { Flag } from "@opencode-ai/core/flag/flag"
import type { ModelMessage } from "ai"
import { ProviderTransform } from "@/provider/transform"
import { ToolJsonSchema } from "@/tool/json-schema"
import type { Permission as PermissionV2 } from "@opencode-ai/schema/permission"
// @ts-ignore
globalThis.AI_SDK_LOG_WARNINGS = false

const decodeMessageInfo = Schema.decodeUnknownExit(SessionV1.Info)
const decodeMessagePart = Schema.decodeUnknownExit(SessionV1.Part)
const MAX_MCP_RESOURCE_BLOB_BYTES = 10 * 1024 * 1024
const SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES = new Set([
  "application/pdf",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
])

const STRUCTURED_OUTPUT_DESCRIPTION = `Use this tool to return your final response in the requested structured format.

IMPORTANT:
- You MUST call this tool exactly once at the end of your response
- The input must be valid JSON matching the required schema
- Complete all necessary research and tool calls BEFORE calling this tool
- This tool provides your final answer - no further actions are taken after calling it`

const STRUCTURED_OUTPUT_SYSTEM_PROMPT = `IMPORTANT: The user has requested structured output. You MUST use the StructuredOutput tool to provide your final response. Do NOT respond with plain text - you MUST call the StructuredOutput tool with your answer formatted according to the schema.`

// meta/muse-spark only supports "auto" for tool_choice. For meta,
// "required" (structured output) is enforced via STRUCTURED_OUTPUT_SYSTEM_PROMPT
// and "none" (max-steps) via MAX_STEPS_PROMPT, not via wire tool_choice.
function normalizeToolChoiceForMeta(
  providerID: string,
  value: "auto" | "required" | "none" | undefined,
): "auto" | "required" | "none" | undefined {
  if (providerID === "meta" && value && value !== "auto") return undefined
  return value
}

function mcpResourceBase64Size(value: string) {
  const trimmed = value.replace(/\s/g, "")
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

function formatMcpResourceBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`
  return `${Math.ceil(value / (1024 * 1024))} MB`
}

function isOrphanedInterruptedTool(part: SessionV1.ToolPart) {
  // cleanup() marks abandoned tool_use blocks this way after retries/aborts.
  // They are not pending work and must not trigger an assistant-prefill request.
  return part.state.status === "error" && part.state.metadata?.interrupted === true
}

// The orchestrator root session is PERSISTENT and coordinates many tasks over
// its lifetime, so its title must be stable and task-independent — it must not
// be renamed by the per-first-message auto-title generator as tasks come and
// go. Any root session driven by the orchestrator agent keeps this fixed name.
const ORCHESTRATOR_TITLE = "Orchestrator"

// Returns the stable, task-independent title a root session should keep instead
// of a per-message auto-generated one, or undefined when normal auto-titling
// applies. `agent` is the triggering agent's name (e.g. "orchestrator");
// `parentID` distinguishes root from child sessions.
function stableRootTitle(input: { agent: string | undefined; parentID: string | undefined }): string | undefined {
  if (input.parentID) return undefined
  if (input.agent === "orchestrator") return ORCHESTRATOR_TITLE
  return undefined
}

export interface Interface {
  readonly cancel: (sessionID: SessionID) => Effect.Effect<void>
  readonly prompt: (input: PromptInput) => Effect.Effect<SessionV1.WithParts, Image.Error>
  readonly loop: (input: LoopInput) => Effect.Effect<SessionV1.WithParts>
  readonly shell: (input: ShellInput) => Effect.Effect<SessionV1.WithParts, Session.BusyError>
  readonly command: (input: CommandInput) => Effect.Effect<SessionV1.WithParts, Image.Error>
  readonly resolvePromptParts: (template: string) => Effect.Effect<PromptInput["parts"]>
  readonly predict: (input: { sessionID: SessionID }) => Effect.Effect<string>
  /** Publish the stored goal again for a client that just opened the session. */
  readonly announceGoal: (sessionID: SessionID) => Effect.Effect<void>
  readonly recap: (input: { sessionID: SessionID }) => Effect.Effect<string>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionPrompt") {}

// Named for what the attempt DID, not what it means to the caller:
// "insert-failed" means the checkpoint exists but the insert was refused,
// which must NOT fall back to compaction (the rebuild will land next turn).
// "rebuild-insufficient" means no checkpoint available now can bring the
// context under the overflow window; the caller uses the existing plain
// compaction fallback, exactly like "writer-failed", with no new notice.
export type RebuildAttempt =
  | "rebuilt"
  | "writer-failed"
  | "insert-failed"
  | "memory-write-off"
  | "rebuild-insufficient"

export interface RebuildInput {
  sessionID: SessionID
  msgs: SessionV1.WithParts[]
  agentID?: string
  agent: string
  model: { providerID: string; id: string }
  writerWaitMs: number
  contextTokens: number
  usableLimit: number
  // Why this rebuild started the writer. Overflow is the default because the
  // automatic branches are the common case; manual /rebuild tags itself.
  trigger?: "overflow" | "rebuild"
  onWaitingForWriter?: Effect.Effect<void>
  // Insert from the on-disk checkpoint without waiting for a writer that is
  // still running later slices (set only by the overflow early exit).
  skipWriterWait?: boolean
  // Poll interval of the overflow early exit; tests shorten it.
  boundaryPollMs?: number
}

export interface RebuildDeps {
  memoryWriteEnabled: boolean
  checkpoint: SessionCheckpoint.Interface
  database: Database.Interface
  rebuild: (input: RebuildInput) => Effect.Effect<boolean>
}

// The live rebuild-vs-compaction decision. The layer binds the real services;
// the guard test drives this same function so the shipped fallback is what is
// asserted, not a test-local copy of it.
// Poll interval of the overflow early exit: one session-row read
// per tick; the fit check runs only when the boundary moved.
const BOUNDARY_POLL_MS = 2_000

export const rebuildEnsuringCheckpoint = Effect.fn("SessionPrompt.rebuildEnsuringCheckpoint")(function* (
  input: RebuildInput,
  deps: RebuildDeps,
) {
  // Step 0: writing is off -> no checkpoint can ever land; caller falls back.
  if (!deps.memoryWriteEnabled) return "memory-write-off" as const

  // Fork-only freshness check. A rebuild only bounds the turn when it
  // discards a meaningful prefix AND the synthetic checkpoint context fits
  // under the overflow window. The loop's MessageV2.filterCompacted
  // (session/message-v2.ts) trims at a `checkpoint` boundary, matching MiMo,
  // so estimateTokensBeforeBoundary is the prefix the rebuild actually drops.
  // MiMo v0.1.11/0.1.12 reuse any checkpoint without this check
  // (packages/opencode/src/session/prompt.ts:459).
  const fits = (boundary: string, msgs: SessionV1.WithParts[]) =>
    Effect.gen(function* () {
      const synthetic = yield* deps.checkpoint
        .renderRebuildContext(input.sessionID, { agentID: input.agentID, skipWriterWait: true })
        .pipe(
          Effect.map((text) => Token.estimate(text)),
          Effect.catch(() => Effect.succeed(0)),
        )
      return RebuildFreshness.rebuildCoversContext({
        contextTokens: input.contextTokens,
        droppedTokens: SessionCheckpoint.estimateTokensBeforeBoundary(msgs, boundary),
        syntheticTokens: synthetic,
        usableLimit: input.usableLimit,
      })
    })
  const rebuild = (msgs: SessionV1.WithParts[] = input.msgs) =>
    deps.rebuild({ ...input, msgs }).pipe(Effect.catch(() => Effect.succeed(false)))
  const currentMsgs = () =>
    MessageV2.filterCompactedEffect(input.sessionID, { agentID: input.agentID ?? "main" }).pipe(
      Effect.provideService(Database.Service, deps.database),
      Effect.catch(() => Effect.succeed(input.msgs)),
    )

  // Step 1 input: the existing checkpoint boundary, if any.
  const hasCP = yield* deps.checkpoint.hasCheckpoint(input.sessionID).pipe(Effect.catch(() => Effect.succeed(false)))
  const existing = hasCP
    ? yield* deps.checkpoint.lastBoundary(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
    : undefined

  // Start a writer if none is running, wait for it inside the existing bound,
  // then report the freshest boundary it left behind (undefined if none).
  const ensureFreshBoundary = Effect.fnUntraced(function* () {
    const running = yield* deps.checkpoint.isWriterRunning(input.sessionID).pipe(
      Effect.catch(() => Effect.succeed(false)),
    )
    if (!running) {
      yield* deps.checkpoint
        .tryStartCheckpointWriter({
          sessionID: input.sessionID,
          model: { providerID: input.model.providerID, modelID: input.model.id },
          promptOps: {} as never,
          level: input.contextTokens,
          trigger: input.trigger ?? "overflow",
        })
        .pipe(Effect.catch(() => Effect.succeed("skipped")))
    }
    if (input.onWaitingForWriter) yield* input.onWaitingForWriter
    // Hordecode-own (MiMo v0.1.11 prompt.ts:418-419 awaits the
    // whole writer run): on the automatic path every settled slice advances
    // the boundary, so the wait ends as soon as a boundary that fits exists.
    // The writer keeps running its later slices detached. writerWaitMs stays
    // the maximum. Manual /rebuild keeps waiting for the whole run.
    const early =
      input.trigger === "rebuild"
        ? Effect.never
        : Effect.gen(function* () {
            let checked = existing
            while (true) {
              yield* Effect.sleep(input.boundaryPollMs ?? BOUNDARY_POLL_MS)
              const boundary = yield* deps.checkpoint
                .lastBoundary(input.sessionID)
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
              if (!boundary || boundary === checked) continue
              checked = boundary
              const current = yield* currentMsgs()
              if (yield* fits(boundary, current)) return { boundary, msgs: current }
            }
          })
    const waitStarted = Date.now()
    const raced = yield* Effect.race(
      deps.checkpoint.waitForWriter(input.sessionID).pipe(
        Effect.as(undefined),
        Effect.catch(() => Effect.succeed(undefined)),
      ),
      early,
    ).pipe(Effect.timeout(input.writerWaitMs), Effect.catch(() => Effect.succeed(undefined)))
    if (raced) {
      yield* Effect.logInfo("overflow wait ended early: a settled writer slice left a boundary that fits", {
        "session.id": input.sessionID,
        waitedMs: Date.now() - waitStarted,
        boundary: raced.boundary,
      })
      return raced
    }
    const boundary = yield* deps.checkpoint
      .lastBoundary(input.sessionID)
      .pipe(Effect.catch(() => Effect.succeed(undefined)))
    return boundary ? { boundary, msgs: undefined } : undefined
  })

  // Step 1: an existing checkpoint that can bound the turn.
  if (existing && (yield* fits(existing, input.msgs))) {
    if (yield* rebuild()) return "rebuilt" as const
    return "insert-failed" as const
  }

  // Step 2: the existing checkpoint (if any) cannot bound the turn. Start or
  // wait for a writer within the existing wait: a fresher boundary may cover
  // more history and fit. If it still cannot, fall back to plain compaction.
  const freshResult = yield* ensureFreshBoundary()
  if (!freshResult) return "writer-failed" as const
  if (freshResult.msgs) {
    // Early exit: fit was checked on this window; insert without waiting for
    // the writer's remaining slices.
    if (yield* deps.rebuild({ ...input, msgs: freshResult.msgs, skipWriterWait: true }).pipe(
      Effect.catch(() => Effect.succeed(false)),
    ))
      return "rebuilt" as const
    return "insert-failed" as const
  }
  const fresh = freshResult.boundary
  if (fresh !== existing) {
    const current = yield* currentMsgs()
    if (yield* fits(fresh, current)) {
      // Fit and insert from the same window; the caller's slice may predate
      // the fresh boundary, so rebuildFromCheckpoint would miss its time.
      if (yield* rebuild(current)) return "rebuilt" as const
      return "insert-failed" as const
    }
  }
  return "rebuild-insufficient" as const
})

// Manual /rebuild outcome. Ported from MiMo v0.1.16
// packages/cli/src/session/prompt.ts:6546-6688, with one
// departure: a failed writer does NOT compact: the context is left unchanged
// and the cause is reported.
export type ManualRebuildOutcome = RebuildAttempt | "writer-running"

export function manualRebuildOutcome(attempt: RebuildAttempt, writerRunning: boolean): ManualRebuildOutcome {
  return attempt === "writer-failed" && writerRunning ? "writer-running" : attempt
}

export function manualRebuildNotice(outcome: ManualRebuildOutcome): string | undefined {
  switch (outcome) {
    case "rebuilt":
      return undefined
    case "writer-running":
      return "The checkpoint writer is still running and has not produced a checkpoint yet. Context is unchanged. Retry /rebuild in a few minutes."
    case "writer-failed":
      return "The checkpoint writer produced no checkpoint, so context was left unchanged. Retry /rebuild, or report this if it repeats."
    case "memory-write-off":
      return "Memory writing is off, so no checkpoint can be written and /rebuild cannot run. Context is unchanged. Set `memory.disable_write` to false in config to enable checkpoint rebuilds."
    case "insert-failed":
      return "A checkpoint exists but its rebuild boundary could not be inserted, so context is unchanged. Retry /rebuild, or report this if it repeats."
    case "rebuild-insufficient":
      return "The latest checkpoint does not cover enough of the current context to rebuild under the model window, so context is unchanged. Retry /rebuild after more turns."
    default:
      return undefined
  }
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const status = yield* SessionStatus.Service
    const sessions = yield* Session.Service
    const agents = yield* Agent.Service
    // The distill prompt globbed hardcoded config roots (24 refused globs
    // in 30 days); the Scope block now lists exactly the asset dirs its permission
    // ruleset allows (agent.ts), so prompt and gate share one source.
    const distillAssetDirs = Effect.fnUntraced(function* () {
      const distill = yield* agents.get("distill").pipe(Effect.catch(() => Effect.succeed(undefined)))
      const memoryRoot = path.join(Global.Path.data, "memory")
      return [
        ...new Set(
          (distill?.permission ?? [])
            .filter((rule) => rule.permission === "external_directory" && rule.action === "allow")
            .map((rule) => rule.pattern)
            .filter((pattern) => !pattern.endsWith("*") && pattern !== memoryRoot && !pattern.startsWith(memoryRoot + path.sep)),
        ),
      ]
    })
    const provider = yield* Provider.Service
    const processor = yield* SessionProcessor.Service
    const compaction = yield* SessionCompaction.Service
    const plugin = yield* Plugin.Service
    const commands = yield* Command.Service
    const config = yield* Config.Service
    const permission = yield* Permission.Service
    const fsys = yield* FSUtil.Service
    const mcp = yield* MCP.Service
    const lsp = yield* LSP.Service
    const registry = yield* ToolRegistry.Service
    const truncate = yield* Truncate.Service
    const image = yield* Image.Service
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const scope = yield* Scope.Scope
    const instruction = yield* Instruction.Service
    const state = yield* SessionRunState.Service
    const revert = yield* SessionRevert.Service
    const summary = yield* SessionSummary.Service
    const sys = yield* SystemPrompt.Service
    const skill = yield* Skill.Service
    const llm = yield* LLM.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const database = yield* Database.Service
    const { db } = database
    const goal = yield* Goal.Service
    const taskGateState = yield* TaskGateState.Service
    const taskRegistry = yield* TaskRegistry.Service
    const bus = yield* Bus.Service
    // Hordecode-own (UXEYE G12): publish the /contract state to the TUI sidebar when it changed (or on
    // demand after /contract), like session.goal (core/src/session/goal.ts Event.Updated).
    const publishContract = (sessionID: SessionID, force = false) =>
      Effect.gen(function* () {
        if (TaskContract.changedSince(sessionID) === undefined && !force) return
        yield* bus
          .publish(ContractUpdated, { sessionID, contract: TaskContract.summary(sessionID) })
          .pipe(Effect.ignore)
      })
    // A goal outlives the process, but clients learn of it from events only: after a reopen it worked on unseen.
    const announceGoal = Effect.fn("SessionPrompt.announceGoal")(function* (sessionID: SessionID) {
      const active = yield* goal.get(sessionID)
      if (!active) return
      yield* bus.publish(Goal.Event.Updated, { sessionID, goal: { condition: active.condition } }).pipe(Effect.ignore)
    })
    const supervisorRegistry = yield* SupervisorRegistryService.Service
    const checkpoint = yield* SessionCheckpoint.Service
    const prune = yield* SessionPrune.Service
    const instructionsNotified = new Set<SessionID>()
    // Optional so the prompt layer keeps working where no question UI is attached.
    const question = yield* Effect.serviceOption(Question.Service)

    // Late-bind prefix-capture helper for checkpoint writer so SessionCheckpoint can call
    // it without forming a layer cycle (ToolRegistry -> SessionCheckpoint -> ToolRegistry).
    // Mirror of MiMo prompt.ts:292-338 + core prompt.ts:398-441, adapted for Hordecode fork.
    // Consumer uses forkCtx: system (passed to MaxMode/handle.process), inheritedMessages
    // (ModelMessage[] prefix), parentPermission (converted to V2 Ruleset), and tools (never dispatched).
    const capture: typeof prefixCaptureRef.current = (input) =>
      Effect.gen(function* () {
        const empty = {
          system: [] as string[],
          tools: {} as Record<string, AITool>,
          inheritedMessages: [] as ModelMessage[],
          parentPermission: [] as PermissionV2.Ruleset,
        }
        const ag = yield* agents.get(input.agentName).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!ag) return empty
        const model = yield* provider
          .getModel(input.providerID as ProviderV2.ID, input.modelID as ModelV2.ID)
          .pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!model) return empty
        const captureSession = yield* sessions.get(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (!captureSession) return empty
        // Build the additions half of the system array; the shared prefix builder
        // adds the agent prompt, memory block, plugin system transform and collapse.
        const [env, instructions, mcpInstructions] = yield* Effect.all([
          sys.environment(model, ag, captureSession.time.created),
          instruction.system().pipe(Effect.orDie),
          sys.mcp(ag, captureSession.permission),
        ]).pipe(
          Effect.catchCause(() => Effect.succeed([[] as string[], [] as string[], undefined] as const)),
        )
        const additions = [...env, ...instructions, ...(mcpInstructions ? [mcpInstructions] : [])]
        const frozenMsgs = structuredClone(input.msgs) as SessionV1.WithParts[]
        yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: frozenMsgs })
        const prefix = yield* buildLLMRequestPrefix({
          sessionID: input.sessionID,
          agent: ag,
          model,
          msgs: frozenMsgs,
          additions,
          permission: captureSession.permission,
        }).pipe(Effect.provideService(LLM.Service, llm), Effect.provideService(ToolRegistry.Service, registry))
        // Convert the parent's effective permission from PermissionV1.Ruleset
        // { permission, pattern, action } to V2 shape { action, resource, effect }
        // expected by fork consumer mapping (prompt.ts:1762-1766). Include the
        // session permission so writer tool filtering matches the parent request.
        const parentPermission = Permission.inheritable(
          Agent.runtimePermission(ag, captureSession.permission),
        ).map((rule) => ({
          action: rule.permission,
          resource: rule.pattern,
          effect: rule.action,
        }))
        return {
          system: prefix.system,
          tools: prefix.tools,
          inheritedMessages: prefix.inheritedMessages,
          parentPermission,
        }
      }).pipe(
        Effect.catchCause(() =>
          Effect.succeed({
            system: [] as string[],
            tools: {} as Record<string, AITool>,
            inheritedMessages: [] as ModelMessage[],
            parentPermission: [] as PermissionV2.Ruleset,
          }),
        ),
      )
    // Hordecode: the spend caps of a session's tree and of this installation. Read before every
    // model call (runLoop spendCaps) and, through spendCapRef, before a checkpoint writer starts.
    const spendCapsFor = Effect.fnUntraced(function* (
      sessionID: SessionID,
      capCfg: { limits?: { max_cost_usd?: number; daily_max_cost_usd?: number } },
    ) {
      const treeLimit = capCfg.limits?.max_cost_usd
      const dailyLimit = capCfg.limits?.daily_max_cost_usd
      if (treeLimit === undefined && dailyLimit === undefined) return undefined
      const budget = yield* Budget.treeBudget(sessions, sessionID)
      const dayStart = Budget.localDayStart(Date.now())
      const caps: Budget.SpendCap[] = []
      if (treeLimit !== undefined) {
        caps.push({
          kind: "tree",
          key: budget.rootID,
          limit: Budget.effectiveLimit(budget.rootID, treeLimit),
          cost: budget.spend.cost,
        })
      }
      if (dailyLimit !== undefined) {
        caps.push({
          kind: "daily",
          key: `daily:${dayStart}`,
          limit: Budget.effectiveLimit(`daily:${dayStart}`, dailyLimit),
          cost: yield* Budget.dailyCost(database.db, dayStart),
        })
      }
      const breached = Budget.stricterCap(caps.filter((cap) => Budget.atLeast(cap.cost, cap.limit)))
      return { budget, caps, breached }
    })
    // Hordecode-own: checkpoint writers ask the live cap verdict (core spend-cap-state.ts).
    const overSpendCap = (sessionID: string) =>
      Effect.gen(function* () {
        const caps = yield* spendCapsFor(sessionID as SessionID, yield* config.get())
        return caps?.breached !== undefined
      }).pipe(Effect.catch(() => Effect.succeed(false)))
    spendCapRef.current = overSpendCap
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (spendCapRef.current === overSpendCap) spendCapRef.current = undefined
      }),
    )
    prefixCaptureRef.current = capture
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (prefixCaptureRef.current === capture) prefixCaptureRef.current = undefined
      }),
    )

    const ops = Effect.fn("SessionPrompt.ops")(function* () {
      return {
        cancel: (sessionID: SessionID) => cancel(sessionID),
        resolvePromptParts: (template: string) => resolvePromptParts(template),
        prompt: (input: PromptInput) => prompt(input).pipe(Effect.catch(Effect.die)),
      } satisfies TaskPromptOps
    })

    const cancel = Effect.fn("SessionPrompt.cancel")(function* (sessionID: SessionID) {
      const { setInterrupted } = yield* Effect.promise(() => import("@opencode-ai/inbox/interrupt-latch"))
      setInterrupted(sessionID)
      yield* Effect.logInfo("cancel", { "session.id": sessionID })
      yield* state.cancel(sessionID)
      // Propagate cancel to child subagent/peer sessions so their loops exit too;
      // otherwise the parent goes idle while children stay busy.
      // Only live rows are cancelled. Finished rows (status "idle",
      // lastOutcome "success" or "failure") keep their outcome; re-cancelling them would
      // overwrite it and send a contradictory "cancelled" notification after "completed".
      // Matches the tool-level cancel, which skips idle rows (packages/opencode/src/tool/supervisor.ts
      // cancel branch), and upstream run-state.ts:111-142, which cancels only running background jobs.
      // The walk covers every descendant session, not only direct children: a subagent can
      // spawn a nested subagent in its own child session (supervisor tool), and that row has
      // no parent link to the root row. Bounded at depth 8, the same bound as the supervisor
      // tool's searchDescendants (packages/opencode/src/tool/supervisor.ts). MiMo 0.1.11 needs no
      // walk here: its subagents share the session, so state.cancel(sessionID) at line 355 of
      // mimocode-v0.1.11 packages/opencode/src/session/prompt.ts already covers every level.
      const cancelDescendants = (sessionID: SessionID, depth: number): Effect.Effect<void> =>
        Effect.gen(function* () {
          if (depth >= 8) return
          const children = yield* sessions.children(sessionID)
          yield* Effect.forEach(children, (child) =>
            Effect.gen(function* () {
              const supers = yield* supervisorRegistry.listBySession(child.id)
              const live = supers.filter((sup) => sup.status === "pending" || sup.status === "running")
              yield* Effect.forEach(
                live,
                (sup) => spawnRef.current?.cancel(child.id, sup.supervisorID, "graceful") ?? Effect.void,
                { concurrency: "unbounded", discard: true },
              )
              // A child still busy after its rows were cancelled runs a turn no row cancel
              // reaches: a peer `session send` turn runs under the turn agent's runner key,
              // not the row's supervisor key that cancelSupervisor interrupts. Stop it like
              // the child view's own interrupt does: the full cancel, which also walks that
              // child's descendants. Hordecode departure: measurement showed root-view
              // Esc leaving such a turn running.
              if (yield* state.isBusy(child.id)) {
                yield* cancel(child.id)
                return
              }
              yield* cancelDescendants(child.id, depth + 1)
            }), { concurrency: "unbounded", discard: true })
        })
      yield* cancelDescendants(sessionID, 0)
    })

    const resolvePromptParts = Effect.fn("SessionPrompt.resolvePromptParts")(function* (template: string) {
      const ctx = yield* InstanceState.context
      const parts: Types.DeepMutable<PromptInput["parts"]> = [{ type: "text", text: template }]
      const files = ConfigMarkdown.files(template)
      const seen = new Set<string>()
      yield* Effect.forEach(
        files,
        Effect.fnUntraced(function* (match) {
          const name = match[1]
          if (!name) return
          if (seen.has(name)) return
          seen.add(name)

          const filepath = name.startsWith("~/")
            ? path.join(os.homedir(), name.slice(2))
            : path.resolve(ctx.worktree, name)

          const info = yield* fsys.stat(filepath).pipe(Effect.option)
          if (Option.isNone(info)) {
            const found = yield* agents.get(name)
            if (found) parts.push({ type: "agent", name: found.name })
            return
          }
          const stat = info.value
          parts.push({
            type: "file",
            url: pathToFileURL(filepath).href,
            filename: name,
            mime: stat.type === "Directory" ? "application/x-directory" : "text/plain",
          })
        }),
        { concurrency: "unbounded", discard: true },
      )
      return parts
    })

    const title = Effect.fn("SessionPrompt.ensureTitle")(function* (input: {
      session: Session.Info
      agent: string | undefined
      history: SessionV1.WithParts[]
      providerID: ProviderV2.ID
      modelID: ModelV2.ID
    }) {
      if (input.session.parentID) return

      // Persistent orchestrator root session: keep a stable, task-independent
      // title. Set it once (if still the default) and SKIP the per-first-message
      // LLM title generation so later tasks never rename it.
      const stable = stableRootTitle({ agent: input.agent, parentID: input.session.parentID })
      if (stable) {
        if (Session.isDefaultTitle(input.session.title))
          yield* sessions
            .setTitle({ sessionID: input.session.id, title: stable })
            .pipe(Effect.catchCause((cause) => Effect.logError("failed to set stable title", { error: Cause.squash(cause) })))
        return
      }

      if (!Session.isDefaultTitle(input.session.title)) return

      const real = (m: SessionV1.WithParts) =>
        m.info.role === "user" && !m.parts.every((p) => "synthetic" in p && p.synthetic)
      const idx = input.history.findIndex(real)
      if (idx === -1) return
      // Allow retry on later turns if title still default. Previously
      // required exactly 1 real user message, so a transient provider outage
      // (command-code 107 "upstream unavailable" while opencode zen was clean)
      // at step 1 left "New session - ..." for ~19min with no retry. Now retry
      // is throttled by the caller (steps 1-4, fresh session check) and this
      // function reuses the first real user message for context. Stable
      // orchestrator path handled above, keeps its fixed title.

      const context = input.history.slice(0, idx + 1)
      const firstUser = context[idx]
      if (!firstUser || firstUser.info.role !== "user") return
      const firstInfo = firstUser.info

      const subtasks = firstUser.parts.filter((p): p is SessionV1.SubtaskPart => p.type === "subtask")
      const onlySubtasks = subtasks.length > 0 && firstUser.parts.every((p) => p.type === "subtask")

      const ag = yield* agents.get("title")
      if (!ag) {
        yield* Effect.logWarning("title agent not found, skipping title generation")
        return
      }
      const agModel = yield* agentModel(ag).pipe(Effect.catchCause(() => Effect.succeed(undefined)))
      const sessionModel = yield* provider.getModel(input.providerID, input.modelID).pipe(
        Effect.catchCause(() => Effect.succeed(undefined)),
      )
      const configured = agModel
        ? yield* provider.getModel(agModel.providerID, agModel.modelID).pipe(
            Effect.catchCause((cause) =>
              Effect.gen(function* () {
                yield* Effect.logWarning("title agent model unavailable; falling back to the session model", {
                  providerID: agModel.providerID,
                  modelID: agModel.modelID,
                  error: Cause.squash(cause),
                })
                return undefined
              }),
            ),
          )
        : undefined
      const mdl = configured ?? sessionModel
      if (!mdl) {
        yield* Effect.logWarning(
          "session's selected model unavailable for title generation; skipping (pick a different model to retry)",
          { providerID: input.providerID, modelID: input.modelID },
        )
        return
      }
      if (titleInFlight.has(input.session.id)) return
      titleInFlight.add(input.session.id)
      yield* Effect.gen(function* () {
        const msgs = onlySubtasks
          ? [{ role: "user" as const, content: subtasks.map((p) => p.prompt).join("\n") }]
          : yield* MessageV2.toModelMessagesEffect(context, mdl)
        const text = yield* llm
          .stream({
            agent: ag,
            user: firstInfo,
            system: [],
            small: true,
            tools: {},
            model: mdl,
            sessionID: input.session.id,
            messages: [{ role: "user", content: "Generate a title for this conversation:\n" }, ...msgs],
          })
          .pipe(
            Stream.filter(LLMEvent.is.textDelta),
            Stream.map((e) => e.text),
            Stream.mkString,
            Effect.orDie,
            Effect.timeout(titleTimeoutMs),
          )
        const cleaned = cleanSessionTitle(text)
        if (!cleaned) return
        const t = cleaned.length > 100 ? cleaned.substring(0, 97) + "..." : cleaned
        yield* sessions
          .setTitle({ sessionID: input.session.id, title: t })
          .pipe(Effect.catchCause((cause) => Effect.logError("failed to generate title", { error: Cause.squash(cause) })))
      }).pipe(Effect.ensuring(Effect.sync(() => titleInFlight.delete(input.session.id))))
    })

    // Prompt suggestions ported from MiMo 0.1.18 packages/cli/src/session/prompt.ts:1384-1444 (predict).
    const predict = Effect.fn("SessionPrompt.predict")(function* (input: { sessionID: SessionID }) {
      const cfg = yield* config.get()
      if (cfg.experimental?.predict_next_prompt === false) return ""
      const current = yield* sessions.get(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!current || current.parentID) return ""
      const history = yield* sessions
        .messages({ sessionID: input.sessionID })
        .pipe(Effect.catch(() => Effect.succeed([])))
      const lastActivity = history.reduce((latest, message) => {
        const info = message.info
        return Math.max(latest, info.role === "assistant" ? (info.time.completed ?? info.time.created) : info.time.created)
      }, current.time.updated)
      const cached = predictCache.get(input.sessionID)
      if (cached && cached.lastActivity === lastActivity) return cached.prediction
      const assistant = history.findLast(
        (message) => message.info.role === "assistant" && message.info.time.completed !== undefined,
      )
      if (!assistant || assistant.info.role !== "assistant") return ""
      const lastUser = history.findLast((message) => message.info.role === "user")
      if (!lastUser || lastUser.info.role !== "user") return ""
      const reply = assistant.parts
        .filter((part): part is SessionV1.TextPart => part.type === "text" && !part.synthetic && !part.ignored)
        .map((part) => part.text)
        .join("\n")
        .trim()
      if (!reply) return ""
      // The prompt asks for the user's language and way of writing; a reply in another language (measured:
      // Korean) pulled the suggestion with it as long as the model saw the reply only.
      const asked = history
        .findLast((message) => message.info.role === "user" && message.parts.some(isTypedText))
        ?.parts.filter(isTypedText)
        .map((part) => part.text)
        .join("\n")
        .trim()
        .slice(0, PREDICT_USER_MAX_CHARS)
      const ag = yield* agents.get("title")
      if (!ag) return ""
      const assistantProviderID = assistant.info.providerID as ProviderV2.ID | undefined
      const assistantModelID = assistant.info.modelID as ModelV2.ID | undefined
      const configured = yield* agentModel(ag, assistantProviderID).pipe(
        Effect.catchCause(() => Effect.succeed(undefined)),
      )
      const configuredModel = configured
        ? yield* provider
            .getModel(configured.providerID, configured.modelID)
            .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const smallModel = assistantProviderID
        ? yield* provider
            .getSmallModel(assistantProviderID)
            .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
        : undefined
      const sessionModel =
        assistantProviderID && assistantModelID
          ? yield* provider
              .getModel(assistantProviderID, assistantModelID)
              .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
          : undefined
      const mdl = configuredModel ?? smallModel ?? sessionModel
      if (!mdl) return ""
      if (predictInFlight.has(input.sessionID)) return ""
      predictInFlight.add(input.sessionID)
      const text = yield* llm
        .stream({
          agent: ag,
          user: lastUser.info,
          system: [],
          prebuiltSystem: [PREDICT_SYSTEM],
          small: true,
          tools: {},
          model: mdl,
          sessionID: input.sessionID,
          messages: [
            {
              role: "user",
              content: asked
                ? `The user's last message:\n${asked}\n\nThe assistant's last reply:\n${capPromptSuggestionContext(reply)}`
                : capPromptSuggestionContext(reply),
            },
          ],
        })
        .pipe(
          Stream.filter(LLMEvent.is.textDelta),
          Stream.map((event) => event.text),
          Stream.mkString,
          Effect.timeout(predictTimeoutMs),
          Effect.catchCause((cause) =>
            Effect.logWarning("predict failed", { error: Cause.squash(cause) }).pipe(Effect.as("")),
          ),
          Effect.ensuring(Effect.sync(() => predictInFlight.delete(input.sessionID))),
        )
      const cleaned = text ? cleanSessionTitle(text) : ""
      const prediction = !cleaned ? "" : cleaned.length > 120 ? cleaned.substring(0, 117) + "..." : cleaned
      // Own filter (MiMo 0.1.18 prompt.ts:1458-1465 has no such filter): a one-word
      // fragment ("signed.") is never a usable next message, so it is dropped.
      const tooShort = prediction.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length < 2
      // A model echoed its own transcript ("assistant:thought: ..."); a role-tagged line is not a user message.
      const roleTagged = /^\s*(assistant|user|system|tool)\s*[:>]/i.test(prediction)
      const safe = tooShort || roleTagged || BLOCKED_PREDICTION.test(prediction) ? "" : prediction
      predictCache.set(input.sessionID, { lastActivity, prediction: safe })
      return safe
    })

    // Local return recap generation and per-activity note cache (no upstream equivalent in opencode 1.19.6 or MiMo 0.1.11/0.1.12).
    const recap = Effect.fn("SessionPrompt.recap")(function* (input: { sessionID: SessionID }) {
      const current = yield* sessions.get(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!current || current.parentID) return ""
      const history = yield* sessions
        .messages({ sessionID: input.sessionID })
        .pipe(Effect.catch(() => Effect.succeed([])))
      const lastActivity = history.reduce((latest, message) => {
        const info = message.info
        return Math.max(latest, info.role === "assistant" ? (info.time.completed ?? info.time.created) : info.time.created)
      }, current.time.updated)
      const assistant = history.findLast(
        (message) => message.info.role === "assistant" && message.info.time.completed !== undefined,
      )
      if (!assistant || assistant.info.role !== "assistant") return ""
      const assistantInfo = assistant.info
      const assistantProviderID = assistantInfo.providerID as ProviderV2.ID | undefined
      const assistantModelID = assistantInfo.modelID as ModelV2.ID | undefined
      // Hordecode: the last three completed replies, not only the last one (a one-line last reply carried too little
      // to outweigh a stale checkpoint).
      const textOf = (message: SessionV1.WithParts) =>
        message.parts
          .filter((part): part is SessionV1.TextPart => part.type === "text" && !part.synthetic && !part.ignored)
          .map((part) => part.text)
          .join("\n")
          .trim()
      const reply = history
        .filter((message) => message.info.role === "assistant" && message.info.time.completed !== undefined)
        .slice(-3)
        .map(textOf)
        .filter(Boolean)
        .join("\n---\n")
      if (!textOf(assistant)) return ""
      const stored = history
        .flatMap((message) => message.parts)
        .find(
          (part): part is SessionV1.TextPart =>
            part.type === "text" &&
            part.ignored === true &&
            part.synthetic === true &&
            (part.metadata?.recap as { lastActivity?: number } | undefined)?.lastActivity === lastActivity,
        )
      if (stored) return stripRecapPrefix(stored.text)
      const cached = recapCache.get(input.sessionID)
      if (cached && cached.lastActivity === lastActivity) return cached.recap
      const lastUser = history.findLast((message) => message.info.role === "user")
      if (!lastUser || lastUser.info.role !== "user") return ""
      const lastUserInfo = lastUser.info
      if (recapInFlight.has(input.sessionID)) return ""
      recapInFlight.add(input.sessionID)
      // Hordecode: asks that timed out while the user was away (this session and its descendants, depth <= 8,
      // newest RECAP_DESCENDANT_LIMIT touched since the last typed message) are named in a deterministic line,
      // kept even when the model summary is empty.
      const since = lastTypedAt(history)
      const descendants: Session.Info[] = []
      let frontier: SessionID[] = [input.sessionID]
      for (let depth = 0; depth < RECAP_MAX_DEPTH && frontier.length > 0; depth++) {
        const level = yield* Effect.forEach(frontier, (id) =>
          sessions.children(id).pipe(Effect.catch(() => Effect.succeed([] as Session.Info[]))),
        ).pipe(Effect.map((lists) => lists.flat()))
        descendants.push(...level)
        if (descendants.length > RECAP_SCAN_CAP) break
        frontier = level.map((c) => c.id)
      }
      const scan = descendants
        .filter((c) => c.time.updated > since)
        .toSorted((a, b) => b.time.updated - a.time.updated)
        .slice(0, RECAP_DESCENDANT_LIMIT)
      const childTimeouts = yield* Effect.forEach(scan, (child) =>
        sessions.messages({ sessionID: child.id }).pipe(
          Effect.map((msgs) => timedOutAfter(msgs, since)),
          Effect.catch(() => Effect.succeed([])),
        ),
      ).pipe(Effect.map((lists) => lists.flat()))
      const timeoutLine = recapTimeoutLine([...timedOutAfter(history, since), ...childTimeouts])
      const result = yield* Effect.gen(function* () {
        const checkpoint = yield* Effect.promise(() => Bun.file(checkpointPath(current.id)).text()).pipe(
          Effect.catchCause(() => Effect.succeed("")),
        )
        const ag = yield* agents.get("title")
        if (!ag) return ""
        const configured = yield* agentModel(ag, assistantProviderID).pipe(
          Effect.catchCause(() => Effect.succeed(undefined)),
        )
        const configuredModel = configured
          ? yield* provider
              .getModel(configured.providerID, configured.modelID)
              .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
          : undefined
        const smallModel = assistantProviderID
          ? yield* provider
              .getSmallModel(assistantProviderID)
              .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
          : undefined
        const sessionModel =
          assistantProviderID && assistantModelID
            ? yield* provider
                .getModel(assistantProviderID, assistantModelID)
                .pipe(Effect.catchCause(() => Effect.succeed(undefined)))
            : undefined
        const mdl = configuredModel ?? smallModel ?? sessionModel
        if (!mdl) return ""
        const text = yield* llm
          .stream({
            agent: ag,
            user: lastUserInfo,
            system: [],
            prebuiltSystem: [RECAP_SYSTEM],
            small: true,
            tools: {},
            model: mdl,
            sessionID: input.sessionID,
            messages: [{ role: "user", content: recapPromptText(checkpoint, reply) }],
          })
          .pipe(
            Stream.filter(LLMEvent.is.textDelta),
            Stream.map((event) => event.text),
            Stream.mkString,
            Effect.timeout(predictTimeoutMs),
            Effect.catchCause((cause) =>
              Effect.logWarning("recap failed", { error: Cause.squash(cause) }).pipe(Effect.as("")),
            ),
          )
        return cleanRecap(text)
      }).pipe(
        Effect.catchCause(() => Effect.succeed("")),
        Effect.map((summary) => [summary, timeoutLine].filter(Boolean).join(" ")),
        // Cache before clearing the in-flight mark, so a request arriving in between hits the cache and
        // never writes a second recap part for the same lastActivity (one recap per idle gap).
        Effect.tap((value) => Effect.sync(() => recapCache.set(input.sessionID, { lastActivity, recap: value }))),
        Effect.ensuring(Effect.sync(() => recapInFlight.delete(input.sessionID))),
      )
      if (!result) return ""
      const full = result
      const now = Date.now()
      yield* sessions
        .updatePart({
          id: PartID.ascending(),
          messageID: assistantInfo.id,
          sessionID: input.sessionID,
          type: "text",
          text: `recap: ${full}`,
          synthetic: true,
          ignored: true,
          time: { start: now, end: now },
          metadata: { recap: { lastActivity } },
        })
        .pipe(Effect.ignore)
      return full
    })

    const handleSubtask = Effect.fn("SessionPrompt.handleSubtask")(function* (input: {
      task: SessionV1.SubtaskPart
      model: Provider.Model
      lastUser: SessionV1.User
      sessionID: SessionID
      session: Session.Info
      msgs: SessionV1.WithParts[]
      supervisorID: string
    }) {
      const { task, model, lastUser, sessionID, session, msgs, supervisorID } = input
      const ctx = yield* InstanceState.context
      const promptOps = yield* ops()
      const { supervisor: supervisorTool } = yield* registry.named()
      const taskModel = task.model ? yield* getModel(task.model.providerID, task.model.modelID, sessionID) : model
      const assistantMessage: SessionV1.Assistant = yield* sessions.updateMessage({
        id: MessageID.ascending(),
        role: "assistant",
        parentID: lastUser.id,
        sessionID,
        mode: task.agent,
        agent: task.agent,
        variant: lastUser.model.variant,
        path: { cwd: ctx.directory, root: ctx.worktree },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        modelID: taskModel.id,
        providerID: taskModel.providerID,
        time: { created: Date.now() },
      })
      let part: SessionV1.ToolPart = yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: assistantMessage.id,
        sessionID: assistantMessage.sessionID,
        type: "tool",
        callID: ulid(),
        tool: SupervisorTool.id,
        state: {
          status: "running",
          input: {
            prompt: task.prompt,
            description: task.description,
            subagent_type: task.agent,
            command: task.command,
          },
          time: { start: Date.now() },
        },
      })
      const taskArgs = {
        operation: {
          action: "run" as const,
          prompt: task.prompt,
          description: task.description,
          subagent_type: task.agent,
          ...(task.command ? { command: task.command } : {}),
        },
      }
      yield* plugin.trigger(
        "tool.execute.before",
        { tool: SupervisorTool.id, sessionID, callID: part.id },
        { args: taskArgs },
      )

      const taskAgent = yield* agents.get(task.agent)
      if (!taskAgent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${task.agent}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
        throw error
      }

      let error: Error | undefined
      const taskAbort = new AbortController()
      const result = yield* supervisorTool
        .execute(taskArgs, {
          agent: task.agent,
          messageID: assistantMessage.id,
          sessionID,
          abort: taskAbort.signal,
          callID: part.callID,
          extra: { bypassAgentCheck: true, promptOps, model: taskModel, variant: task.model ? undefined : lastUser.model.variant },
          messages: msgs,
          metadata: (val: { title?: string; metadata?: Record<string, any> }) =>
            Effect.gen(function* () {
              part = yield* sessions.updatePart({
                ...part,
                type: "tool",
                state: { ...part.state, ...val },
              } satisfies SessionV1.ToolPart)
              // Refresh supervisor activity while the task tool is active.
              yield* supervisorRegistry.touchActivity(sessionID, supervisorID).pipe(Effect.ignoreCause)
            }),
          // Forward the task abort signal so a pending prompt closes when the task is aborted.
          ask: (req: any) =>
            permission
              .ask(
                {
                  ...req,
                  sessionID,
                  ruleset: Agent.runtimePermission(taskAgent, session.permission),
                },
                taskAbort.signal,
              )
              .pipe(Effect.orDie),
        })
        .pipe(
          Effect.catchCause((cause) => {
            const defect = Cause.squash(cause)
            error = defect instanceof Error ? defect : new Error(String(defect))
            return Effect.logError("subtask execution failed", {
              error,
              agent: task.agent,
              description: task.description,
            })
          }),
          Effect.onInterrupt(() =>
            Effect.gen(function* () {
              taskAbort.abort()
              assistantMessage.finish = "tool-calls"
              assistantMessage.time.completed = Date.now()
              yield* sessions.updateMessage(assistantMessage)
              if (part.state.status === "running") {
                yield* sessions.updatePart({
                  ...part,
                  state: {
                    status: "error",
                    error: "Cancelled",
                    time: { start: part.state.time.start, end: Date.now() },
                    metadata: part.state.metadata,
                    input: part.state.input,
                  },
                } satisfies SessionV1.ToolPart)
              }
            }),
          ),
        )

      const attachments = result?.attachments?.map((attachment) => ({
        ...attachment,
        id: PartID.ascending(),
        sessionID,
        messageID: assistantMessage.id,
      }))

      yield* plugin.trigger(
        "tool.execute.after",
        { tool: SupervisorTool.id, sessionID, callID: part.id, args: taskArgs },
        result,
      )

      assistantMessage.finish = "tool-calls"
      assistantMessage.time.completed = Date.now()
      yield* sessions.updateMessage(assistantMessage)

      if (result && part.state.status === "running") {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "completed",
            input: part.state.input,
            title: result.title,
            metadata: result.metadata,
            output: result.output,
            attachments,
            time: { ...part.state.time, end: Date.now() },
          },
        } satisfies SessionV1.ToolPart)
      }

      if (!result) {
        yield* sessions.updatePart({
          ...part,
          state: {
            status: "error",
            error: error ? `Tool execution failed: ${error.message}` : "Tool execution failed",
            time: {
              start: part.state.status === "running" ? part.state.time.start : Date.now(),
              end: Date.now(),
            },
            metadata: part.state.status === "pending" ? undefined : part.state.metadata,
            input: part.state.input,
          },
        } satisfies SessionV1.ToolPart)
      }

      // Refresh supervisor activity when the task tool completes.
      yield* supervisorRegistry.touchActivity(sessionID, supervisorID, { force: true }).pipe(Effect.ignoreCause)

      if (!task.command) return

      const summaryUserMsg: SessionV1.User = {
        id: MessageID.ascending(),
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: lastUser.agent,
        model: lastUser.model,
      }
      yield* sessions.updateMessage(summaryUserMsg)
      yield* sessions.updatePart({
        id: PartID.ascending(),
        messageID: summaryUserMsg.id,
        sessionID,
        type: "text",
        text: "Summarize the task tool output above and continue with your task.",
        synthetic: true,
      } satisfies SessionV1.TextPart)
    })

    const shellImpl = Effect.fn("SessionPrompt.shellImpl")(function* (input: ShellInput, ready?: Latch.Latch) {
      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const markReady = ready ? ready.open.pipe(Effect.asVoid) : Effect.void
          const { msg, part, cwd } = yield* Effect.gen(function* () {
            const ctx = yield* InstanceState.context
            const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
            if (session.revert) {
              yield* revert.cleanup(session)
            }
            const agent = yield* agents.get(input.agent)
            if (!agent) {
              const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
              const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
              const error = new NamedError.Unknown({ message: `Agent not found: "${input.agent}".${hint}` })
              yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
              throw error
            }
            const model =
              input.model ?? (yield* agentModel(agent)) ?? (yield* currentModel(input.sessionID))
            const userMsg: SessionV1.User = {
              id: input.messageID ?? MessageID.ascending(),
              sessionID: input.sessionID,
              time: { created: Date.now() },
              role: "user",
              agent: input.agent,
              model: { providerID: model.providerID, modelID: model.modelID },
            }
            yield* sessions.updateMessage(userMsg)
            const userPart: SessionV1.Part = {
              type: "text",
              id: PartID.ascending(),
              messageID: userMsg.id,
              sessionID: input.sessionID,
              text: "The following tool was executed by the user",
              synthetic: true,
            }
            yield* sessions.updatePart(userPart)

            const msg: SessionV1.Assistant = {
              id: MessageID.ascending(),
              sessionID: input.sessionID,
              parentID: userMsg.id,
              mode: input.agent,
              agent: input.agent,
              cost: 0,
              path: { cwd: ctx.directory, root: ctx.worktree },
              time: { created: Date.now() },
              role: "assistant",
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              modelID: model.modelID,
              providerID: model.providerID,
            }
            yield* sessions.updateMessage(msg)
            const started = Date.now()
            const part: SessionV1.ToolPart = {
              type: "tool",
              id: PartID.ascending(),
              messageID: msg.id,
              sessionID: input.sessionID,
              tool: ShellID.ToolID,
              callID: ulid(),
              state: {
                status: "running",
                time: { start: started },
                input: { command: input.command },
              },
            }
            yield* sessions.updatePart(part)
            return { msg, part, cwd: ctx.directory }
          }).pipe(Effect.ensuring(markReady))

          const cfg = yield* config.get()
          // K6: a project-selected shell is gated like tool/shell.ts; denied falls back.
          const sh = promptShell(cfg)
          const args = Shell.args(sh, input.command, cwd)
          let output = ""
          let aborted = false

          const finish = Effect.uninterruptible(
            Effect.gen(function* () {
              if (aborted) {
                output += "\n\n" + ["<metadata>", "User aborted the command", "</metadata>"].join("\n")
              }
              const completed = Date.now()
              if (!msg.time.completed) {
                msg.time.completed = completed
                yield* sessions.updateMessage(msg)
              }
              if (part.state.status === "running") {
                part.state = {
                  status: "completed",
                  time: { ...part.state.time, end: completed },
                  input: part.state.input,
                  title: "",
                  metadata: { output },
                  output,
                }
                yield* sessions.updatePart(part)
              }
              // Refresh supervisor activity when the shell tool finishes.
              yield* supervisorRegistry.touchActivity(input.sessionID, "main", { force: true }).pipe(Effect.ignoreCause)
            }),
          )

          const exit = yield* restore(
            Effect.gen(function* () {
              const shellEnv = yield* plugin.trigger(
                "shell.env",
                { cwd, sessionID: input.sessionID, callID: part.callID },
                { env: {} },
              )
              const cmd = ChildProcess.make(sh, args, {
                cwd,
                // The parent environment minus credentials, as the shell tool passes it.
                extendEnv: false,
                // opencode 96f17ba0f (#72433): a user `!` command has no terminal either.
                env: { ...withoutCredentials(process.env), ...NON_INTERACTIVE_ENV, ...shellEnv.env, TERM: "dumb" },
                stdin: "ignore",
                forceKillAfter: "3 seconds",
              })
              const handle = yield* spawner.spawn(cmd)
              yield* Stream.runForEach(Stream.decodeText(handle.all), (chunk) =>
                Effect.gen(function* () {
                  output += chunk
                  if (part.state.status === "running") {
                    part.state.metadata = { output }
                    yield* sessions.updatePart(part)
                    // Refresh supervisor activity on shell output progress.
                    yield* supervisorRegistry.touchActivity(input.sessionID, "main").pipe(Effect.ignoreCause)
                  }
                }),
              )
              yield* handle.exitCode
            }).pipe(Effect.scoped, Effect.orDie),
          ).pipe(Effect.exit)

          if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause) && !Cause.hasDies(exit.cause)) {
            aborted = true
          }
          yield* finish

          if (Exit.isFailure(exit) && !aborted && !Cause.hasInterruptsOnly(exit.cause)) {
            return yield* Effect.failCause(exit.cause)
          }

          return { info: msg, parts: [part] }
        }),
      )
    })

    const getModel = Effect.fn("SessionPrompt.getModel")(function* (
      providerID: ProviderV2.ID,
      modelID: ModelV2.ID,
      sessionID: SessionID,
    ) {
      const exit = yield* provider.getModel(providerID, modelID).pipe(Effect.exit)
      if (Exit.isSuccess(exit)) return exit.value
      const err = Cause.squash(exit.cause)
      if (Provider.ModelNotFoundError.isInstance(err)) {
        yield* events.publish(Session.Event.Error, {
          sessionID,
          error: new NamedError.Unknown({ message: err.message }).toObject(),
        })
      }
      return yield* Effect.die(err)
    })

    type CurrentModel = { providerID: ProviderV2.ID; modelID: ModelV2.ID; variant?: string }
    const currentModel: (sessionID: SessionID) => Effect.Effect<CurrentModel> = Effect.fnUntraced(function* (sessionID) {
      const current = yield* db
        .select({ model: SessionTable.model, parentID: SessionTable.parent_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
        .pipe(Effect.orDie)
      if (current?.model) {
        return {
          providerID: ProviderV2.ID.make(current.model.providerID),
          modelID: ModelV2.ID.make(current.model.id),
          ...(current.model.variant && current.model.variant !== "default" ? { variant: current.model.variant } : {}),
        }
      }
      const match = yield* sessions
        .findMessage(sessionID, (m) => m.info.role === "user" && !!m.info.model)
        .pipe(Effect.orDie)
      if (Option.isSome(match) && match.value.info.role === "user") return match.value.info.model
      // Hordecode-own (opencode 1.19.6 session/prompt.ts and MiMo 0.1.12 tool/workflow.ts:231 go to the
      // provider default here): a child session nobody named a model for, such as a workflow step, runs on its parent's
      // model. The default is the first of the provider's list, so steps ran on a paid model under a free one.
      if (current?.parentID) {
        return yield* currentModel(current.parentID)
      }
      return yield* provider.defaultModel().pipe(Effect.orDie)
    })

    // Model-value resolution lives in ./model-value.ts; these bind this layer's Provider instance.
    const resolveModelValue = (ref: string, log: Record<string, unknown>, contextProviderID?: ProviderV2.ID) =>
      ModelValue.resolveModelValue(provider, ref, log, contextProviderID)
    const agentModel = (ag: Agent.Info, contextProviderID?: ProviderV2.ID) =>
      ModelValue.agentModel(provider, ag, contextProviderID)

    const createUserMessage = Effect.fn("SessionPrompt.createUserMessage")(function* (input: PromptInput) {
      const current = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      const agentName = input.agent ?? current.agent
      const ag = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!ag) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      const resolvedAgentModel = yield* agentModel(ag, input.model?.providerID)
      const named = input.model ?? resolvedAgentModel
      const sessionModel: CurrentModel | undefined = named ? undefined : yield* currentModel(input.sessionID)
      const model = named ?? sessionModel!
      const same =
        resolvedAgentModel &&
        model.providerID === resolvedAgentModel.providerID &&
        model.modelID === resolvedAgentModel.modelID
      const full =
        !input.variant && ag.variant && same
          ? yield* provider
              .getModel(model.providerID, model.modelID)
              .pipe(Effect.catchIf(Provider.ModelNotFoundError.isInstance, () => Effect.succeed(undefined)))
          : undefined
      // Hordecode-own (opencode v1.19.6 session/prompt.ts drops it): a prompt that names no model, such as a scheduled one
      // or a workflow step, keeps the reasoning level the person chose; it also reset the level of the session.
      const variant =
        input.variant ?? (ag.variant && full?.variants?.[ag.variant] ? ag.variant : undefined) ?? sessionModel?.variant

      const info: SessionV1.User = {
        id: input.messageID ?? MessageID.ascending(),
        role: "user",
        sessionID: input.sessionID,
        time: { created: Date.now() },
        tools: input.tools,
        agent: ag.name,
        agentID: input.agentID,
        model: {
          providerID: model.providerID,
          modelID: model.modelID,
          variant,
        },
        system: input.system,
        format: input.format,
      }

      if (
        current.agent !== info.agent ||
        current.model?.providerID !== info.model.providerID ||
        current.model?.id !== info.model.modelID ||
        (current.model?.variant === "default" ? undefined : current.model?.variant) !== info.model.variant
      ) {
        yield* sessions.setAgentModel({
          sessionID: input.sessionID,
          agent: info.agent,
          model: {
            id: info.model.modelID,
            providerID: info.model.providerID,
            variant: info.model.variant ?? "default",
          },
          time: info.time.created,
        })
      }

      yield* Effect.addFinalizer(() => instruction.clear(info.id))

      type Draft<T> = T extends SessionV1.Part ? Omit<T, "id"> & { id?: string } : never
      const assign = (part: Draft<SessionV1.Part>): SessionV1.Part => ({
        ...part,
        id: part.id ? PartID.make(part.id) : PartID.ascending(),
      })

      const resolvePart: (part: PromptInput["parts"][number]) => Effect.Effect<Draft<SessionV1.Part>[]> = Effect.fn(
        "SessionPrompt.resolveUserPart",
      )(function* (part) {
        if (part.type === "file") {
          if (part.source?.type === "resource") {
            const { clientName, uri } = part.source
            yield* Effect.logInfo("mcp resource", { clientName, uri, mime: part.mime })
            const pieces: Draft<SessionV1.Part>[] = [
              {
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Reading MCP resource: ${part.filename} (${uri})`,
              },
            ]
            const exit = yield* mcp.readResource(clientName, uri).pipe(Effect.exit)
            if (Exit.isSuccess(exit)) {
              const content = exit.value
              const items = Array.isArray(content.contents) ? content.contents : [content.contents]
              for (const c of items) {
                if (!c || typeof c !== "object") continue
                if ("text" in c && typeof c.text === "string" && c.text) {
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: c.text,
                  })
                } else if ("blob" in c && typeof c.blob === "string" && c.blob) {
                  const mime = "mimeType" in c && typeof c.mimeType === "string" ? c.mimeType : part.mime
                  const filename = "uri" in c && typeof c.uri === "string" ? c.uri : part.filename
                  const size = mcpResourceBase64Size(c.blob)
                  if (!SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES.has(mime)) {
                    pieces.push({
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `[Binary MCP resource omitted: ${filename ?? uri} (${mime}, ${formatMcpResourceBytes(size)}) is not a supported attachment type]`,
                    })
                    continue
                  }
                  if (size > MAX_MCP_RESOURCE_BLOB_BYTES) {
                    pieces.push({
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `[Binary MCP resource omitted: ${filename ?? uri} (${mime}, ${formatMcpResourceBytes(size)}) exceeds ${formatMcpResourceBytes(MAX_MCP_RESOURCE_BLOB_BYTES)}]`,
                    })
                    continue
                  }
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `[Binary MCP resource attached: ${filename ?? uri} (${mime})]`,
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "file",
                    mime,
                    filename,
                    url: `data:${mime};base64,${c.blob}`,
                  })
                }
              }
            } else {
              const error = Cause.squash(exit.cause)
              yield* Effect.logError("failed to read MCP resource", { error, clientName, uri })
              const message = error instanceof Error ? error.message : String(error)
              pieces.push({
                messageID: info.id,
                sessionID: input.sessionID,
                type: "text",
                synthetic: true,
                text: `Failed to read MCP resource ${part.filename}: ${message}`,
              })
            }
            return pieces
          }
          const url = new URL(part.url)
          switch (url.protocol) {
            case "data:":
              if (part.mime === "text/plain") {
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify({ filePath: part.filename })}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: decodeDataUrl(part.url),
                  },
                  { ...part, messageID: info.id, sessionID: input.sessionID },
                ]
              }
              break
            case "file:": {
              yield* Effect.logInfo("file", { mime: part.mime })
              const filepath = fileURLToPath(part.url)
              const mime = (yield* fsys.isDir(filepath)) ? "application/x-directory" : part.mime

              const { read } = yield* registry.named()
              const execRead = (args: Parameters<typeof read.execute>[0], extra?: Tool.Context["extra"]) => {
                const controller = new AbortController()
                return read
                  .execute(args, {
                    sessionID: input.sessionID,
                    abort: controller.signal,
                    agent: input.agent!,
                    messageID: info.id,
                    extra: { bypassCwdCheck: true, ...extra },
                    messages: [],
                    metadata: () => Effect.void,
                    ask: () => Effect.void,
                  })
                  .pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())))
              }

              if (mime === "text/plain") {
                let offset: number | undefined
                let limit: number | undefined
                const range = { start: url.searchParams.get("start"), end: url.searchParams.get("end") }
                if (range.start != null) {
                  const filePathURI = part.url.split("?")[0]
                  let start = parseInt(range.start)
                  let end = range.end ? parseInt(range.end) : undefined
                  if (start === end) {
                    const symbols = yield* lsp.documentSymbol(filePathURI).pipe(Effect.catch(() => Effect.succeed([])))
                    for (const symbol of symbols) {
                      let r: LSP.Range | undefined
                      if ("range" in symbol) r = symbol.range
                      else if ("location" in symbol) r = symbol.location.range
                      if (r?.start?.line && r?.start?.line === start) {
                        start = r.start.line
                        end = r?.end?.line ?? start
                        break
                      }
                    }
                  }
                  offset = Math.max(start, 1)
                  if (end) limit = end - (offset - 1)
                }
                const args = { filePath: filepath, offset, limit }
                const pieces: Draft<SessionV1.Part>[] = [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                ]
                const exit = yield* provider.getModel(info.model.providerID, info.model.modelID).pipe(
                  Effect.flatMap((mdl) => execRead(args, { model: mdl })),
                  Effect.exit,
                )
                if (Exit.isSuccess(exit)) {
                  const result = exit.value
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: result.output,
                  })
                  if (result.attachments?.length) {
                    pieces.push(
                      ...result.attachments.map((a) => ({
                        ...a,
                        synthetic: true,
                        filename: a.filename ?? part.filename,
                        messageID: info.id,
                        sessionID: input.sessionID,
                      })),
                    )
                  } else {
                    pieces.push({ ...part, mime, messageID: info.id, sessionID: input.sessionID })
                  }
                } else {
                  const error = Cause.squash(exit.cause)
                  yield* Effect.logError("failed to read file", { error, filepath })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* events.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  pieces.push({
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                  })
                }
                return pieces
              }

              if (mime === "application/x-directory") {
                const args = { filePath: filepath }
                const exit = yield* execRead(args).pipe(Effect.exit)
                if (Exit.isFailure(exit)) {
                  const error = Cause.squash(exit.cause)
                  yield* Effect.logError("failed to read directory", { error, filepath })
                  const message = error instanceof Error ? error.message : String(error)
                  yield* events.publish(Session.Event.Error, {
                    sessionID: input.sessionID,
                    error: new NamedError.Unknown({ message }).toObject(),
                  })
                  return [
                    {
                      messageID: info.id,
                      sessionID: input.sessionID,
                      type: "text",
                      synthetic: true,
                      text: `Read tool failed to read ${filepath} with the following error: ${message}`,
                    },
                  ]
                }
                return [
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: `Called the Read tool with the following input: ${JSON.stringify(args)}`,
                  },
                  {
                    messageID: info.id,
                    sessionID: input.sessionID,
                    type: "text",
                    synthetic: true,
                    text: exit.value.output,
                  },
                  { ...part, mime, messageID: info.id, sessionID: input.sessionID },
                ]
              }

              return [
                {
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "text",
                  synthetic: true,
                  text: `Called the Read tool with the following input: {"filePath":"${filepath}"}`,
                },
                {
                  id: part.id,
                  messageID: info.id,
                  sessionID: input.sessionID,
                  type: "file",
                  url:
                    `data:${mime};base64,` +
                    Buffer.from(yield* fsys.readFile(filepath).pipe(Effect.catch(Effect.die))).toString("base64"),
                  mime,
                  filename: part.filename!,
                  source: part.source,
                },
              ]
            }
          }
        }

        if (part.type === "agent") {
          const perm = Permission.evaluate("task", part.name, ag.permission)
          const hint = perm.action === "deny" ? " . Invoked by user; guaranteed to exist." : ""
          return [
            { ...part, messageID: info.id, sessionID: input.sessionID },
            {
              messageID: info.id,
              sessionID: input.sessionID,
              type: "text",
              synthetic: true,
              text:
                " Use the above message and context to generate a prompt and call the task tool with subagent: " +
                part.name +
                hint,
            },
          ]
        }

        return [{ ...part, messageID: info.id, sessionID: input.sessionID }]
      })

      const resolvedParts = yield* Effect.forEach(input.parts, resolvePart, { concurrency: "unbounded" }).pipe(
        Effect.map((x) => x.flat().map(assign)),
      )

      yield* plugin.trigger(
        "chat.message",
        {
          sessionID: input.sessionID,
          agent: input.agent,
          model: input.model,
          messageID: input.messageID,
          variant: input.variant,
        },
        { message: info, parts: resolvedParts },
      )

      const parts = yield* Effect.forEach(resolvedParts, (part) =>
        part.type === "file" && part.mime.startsWith("image/")
          ? image.normalize(part).pipe(
              Effect.catchIf(
                (error) => error instanceof Image.ResizerUnavailableError,
                () => Effect.succeed(part),
              ),
            )
          : Effect.succeed(part),
      )

      const parsed = decodeMessageInfo(info, { errors: "all", propertyOrder: "original" })
      if (Exit.isFailure(parsed)) {
        yield* Effect.logError("invalid user message before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          agent: info.agent,
          model: info.model,
          cause: Cause.pretty(parsed.cause),
        })
      }
      for (const [index, part] of parts.entries()) {
        const p = decodeMessagePart(part, { errors: "all", propertyOrder: "original" })
        if (Exit.isSuccess(p)) continue
        yield* Effect.logError("invalid user part before save", {
          sessionID: input.sessionID,
          messageID: info.id,
          partID: part.id,
          partType: part.type,
          index,
          cause: Cause.pretty(p.cause),
          part,
        })
      }

      yield* sessions.updateMessage(info)
      for (const part of parts) yield* sessions.updatePart(part)

      return { info, parts }
    }, Effect.scoped)

    const prompt: (input: PromptInput) => Effect.Effect<SessionV1.WithParts, Image.Error> = Effect.fn(
      "SessionPrompt.prompt",
    )(function* (input: PromptInput) {
      // Cron (`source: "hook"`) and supervisor (`source: "spawn"`) prompts are
      // internal turns: they must not clear the interrupt latch and must not
      // revert user-visible work. HTTP/TUI prompts omit `source` and keep the
      // user-turn behavior. Mirrors core/src/session/prompt.ts:3151-3157.
      const internal = input.source === "hook" || input.source === "spawn"
      if (!internal) {
        const { clearInterrupted } = yield* Effect.promise(() => import("@opencode-ai/inbox/interrupt-latch"))
        clearInterrupted(input.sessionID)
      }
      const session = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
      // Explicit activation: a user turn makes this session the active prompt
      // target and binds the process-wide scheduler to it. Internal turns
      // (cron hook, supervisor spawn) and background Session.get reads never
      // re-bind the scheduler.
      if (!internal) yield* sessions.activate(input.sessionID)
      if (!internal) yield* revert.cleanup(session)
      // Ported from MiMo 0.1.12 packages/opencode/src/session/prompt.ts:2654-2668:
      // settle assistant rows left without `time.completed` by a crash/interrupt.
      // Sweep immediately only when the session is idle; a busy session keeps rows
      // younger than ORPHAN_AGE_MS.
      if (!internal) {
        const current = yield* status.get(input.sessionID)
        yield* sweepOrphanAssistants(
          {
            messages: (sessionID) => sessions.messages({ sessionID, agentID: "*" }),
            isRunning: (agentID) => state.isRunning(input.sessionID, agentID),
            updateMessage: (msg) => sessions.updateMessage(msg),
          },
          input.sessionID,
          current.type === "idle",
        ).pipe(Effect.orDie)
        // Ported from MiMo 0.1.12 packages/opencode/src/session/prompt.ts:2621-2649:
        // repair tool parts a killed process left running/pending, main slice only.
        yield* sweepOrphanToolParts(
          {
            messages: (sessionID) => sessions.messages({ sessionID }),
            isRunning: (agentID) => state.isRunning(input.sessionID, agentID),
            updatePart: (part) => sessions.updatePart(part),
          },
          input.sessionID,
          current.type === "idle",
        ).pipe(Effect.orDie)
      }
      const message = yield* createUserMessage(input)
      yield* sessions.touch(input.sessionID)

      const permissions: PermissionV1.Rule[] = []
      for (const [t, enabled] of Object.entries(input.tools ?? {})) {
        permissions.push({ permission: t, action: enabled ? "allow" : "deny", pattern: "*" })
      }
      if (permissions.length > 0) {
        session.permission = permissions
        yield* sessions.setPermission({ sessionID: session.id, permission: permissions })
      }

      if (input.noReply === true) return message
      // Fork delta: MiMo v0.1.18 session/prompt.ts:2403-2412 refreshes skill
      // discovery at the user-turn boundary (skill/index.ts:345); 0.1.16 only
      // reloads on demand (skill/index.ts:351-354). prompt() entry is that
      // boundary here, so rescan once per turn and see a SKILL.md written
      // mid-session on the next request.
      yield* skill.refresh()
      // Ported from MiMo prompt.ts:4776-4777 and :4842 (task_id passed to the loop).
      return yield* loop({
        sessionID: input.sessionID,
        agentID: input.agentID,
        task_id: input.task_id,
        steps: input.steps,
        token_cap: input.token_cap,
        wall_time_ms: input.wall_time_ms,
      })
    })

    const lastAssistant = Effect.fnUntraced(function* (sessionID: SessionID, agentID?: string) {
      if (agentID !== undefined) {
        const own = yield* sessions.messages({ sessionID, agentID }).pipe(Effect.orDie)
        const lastAsst = own.findLast((m) => m.info.role === "assistant")
        if (lastAsst) return lastAsst
        if (own.length > 0) return own[own.length - 1]
      }
      const match = yield* sessions
        .findMessage(sessionID, (m) => m.info.role !== "user", { agentID: "*" })
        .pipe(Effect.orDie)
      if (Option.isSome(match)) return match.value
      const msgs = yield* sessions.messages({ sessionID, limit: 1, agentID: "*" }).pipe(Effect.orDie)
      if (msgs.length > 0) return msgs[0]
      throw new Error("Impossible")
    })

    // Checkpoint-rebuild machinery (ported from v0.1.11 prompt.ts:3145-3305).
    // MANUAL_WRITER_WAIT_MS: a manual /rebuild may wait long enough for a cold
    // writer (it may need to boot a whole new session for the writer agent).
    const MANUAL_WRITER_WAIT_MS = 300_000
    // AUTO_WRITER_WAIT_MS: 180s is the top of the writer's self-documented
    // 60-180s band. Abandoning the wait does NOT cancel the writer -- it keeps
    // running detached, so the checkpoint still lands for the next overflow.
    const AUTO_WRITER_WAIT_MS = 180_000

    const rebuildFromCheckpoint = Effect.fn("SessionPrompt.rebuildFromCheckpoint")(function* (input: RebuildInput) {
      const hasCP = yield* checkpoint.hasCheckpoint(input.sessionID).pipe(Effect.catch(() => Effect.succeed(false)))
      if (!hasCP) return false
      const boundary = yield* checkpoint.lastBoundary(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!boundary) return false
      const boundaryMsg = input.msgs.find((m) => m.info.id === boundary)
      const inserted = yield* checkpoint
        .insertRebuildBoundary({
          sessionID: input.sessionID,
          boundary,
          lastMessageInfo: computeLastMessageInfo(input.msgs.map((m) => m.info)),
          agentID: input.agentID,
          agent: input.agent,
          model: { providerID: input.model.providerID, modelID: input.model.id },
          boundaryCreatedAt: boundaryMsg?.info.time.created,
          skipWriterWait: input.skipWriterWait,
        })
        .pipe(Effect.catch(() => Effect.succeed(false)))
      if (inserted) yield* prune.resetThresholds(input.sessionID)
      return inserted
    })

    // Binds the live services the module-level decision needs. The decision
    // itself stays at module scope so the guard test exercises shipped code.
    const attemptRebuild = (input: RebuildInput) =>
      Effect.gen(function* () {
        return yield* rebuildEnsuringCheckpoint(input, {
          memoryWriteEnabled: isMemoryWriteEnabled(yield* config.get()),
          checkpoint,
          database,
          rebuild: rebuildFromCheckpoint,
        })
      })

    const MEMORY_WRITE_OFF_FALLBACK_NOTICE =
      "Memory writing is off, so no checkpoint can be written for this session and the context was compacted instead of rebuilt from one. Compaction is what runs whenever the context fills up: earlier turns leave the model's view without a summary, which can weaken continuity on long-running work. Nothing is broken and the session keeps working -- to get checkpoint rebuilds back, set `memory.disable_write` to false in config."
    const memoryWriteOffNoticed = new Set<SessionID>()

    const noticeMemoryWriteOffFallback = Effect.fn("SessionPrompt.noticeMemoryWriteOffFallback")(function* (
      sessionID: SessionID,
    ) {
      if (memoryWriteOffNoticed.has(sessionID)) return MEMORY_WRITE_OFF_FALLBACK_NOTICE
      memoryWriteOffNoticed.add(sessionID)
      const msgs = yield* sessions.messages({ sessionID }).pipe(Effect.orDie)
      const anchor =
        msgs.findLast((m) => m.parts.some((p) => p.type === "compaction")) ?? msgs[msgs.length - 1]
      if (!anchor) return MEMORY_WRITE_OFF_FALLBACK_NOTICE
      const now = Date.now()
      yield* sessions
        .updatePart({
          id: PartID.ascending(),
          messageID: anchor.info.id,
          sessionID,
          type: "text",
          text: MEMORY_WRITE_OFF_FALLBACK_NOTICE,
          synthetic: true,
          ignored: true,
          time: { start: now, end: now },
        })
        .pipe(Effect.ignore)
      return MEMORY_WRITE_OFF_FALLBACK_NOTICE
    })

    // DSML salvage: run the complete text-form calls of a finished assistant message as real tool calls.
    // handle.replay records the tool parts on that message and executes them through the same resolved tools
    // (SessionTools.resolve, so permission asks, denials and plugin hooks are the normal ones). Returns
    // "continue" when the loop should go on (results go back to the model), "stop" when a denial or error
    // ended the turn (visible in the tool part), undefined when nothing ran (the caller shows the notice).
    const salvageDsmlCalls = Effect.fn("SessionPrompt.salvageDsmlCalls")(function* (input: {
      lastUser: SessionV1.User
      lastAssistant: SessionV1.Assistant
      msgs: SessionV1.WithParts[]
      calls: readonly { name: string; arguments: Record<string, unknown> }[]
      agentID?: string
      task_id?: string
      session: Session.Info
      step: number
      steps?: number
    }) {
      const { lastUser, lastAssistant, session } = input
      const sessionID = session.id
      const agent = yield* agents.get(lastUser.agent)
      if (!agent) return undefined
      // Same budget as the loop (maxSteps at the top of the iteration): the step that
      // wrote the DSML was the last one allowed, the model had its tools switched off on
      // it, so its calls do not run.
      // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1178 (agent.steps ?? Infinity)
      const limit = resolveStepLimit({
        spawn: input.steps,
        agent: agent.steps,
        global: (yield* config.get()).steps,
        fallback: Infinity,
      })
      if (input.step >= limit) return undefined
      const model = yield* getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID)
      const handle = yield* processor.create({ assistantMessage: lastAssistant, sessionID, model })
      // The loop's own agentID: the DSML retry re-entry user message carries none, so lastUser.agentID is
      // empty after retries and would lose the supervisor row (and with it the tool allowlist).
      const effectiveAgentID = input.agentID ?? lastUser.agentID
      const supervisorRow = effectiveAgentID
        ? yield* supervisorRegistry.get(sessionID, effectiveAgentID).pipe(Effect.orElseSucceed(() => undefined))
        : undefined
      const askSupervisor =
        lastUser.agent && session.parentID
          ? supervisorRow
            ? {
                agent: supervisorRow.agent,
                background: supervisorRow.background,
                mode: supervisorRow.mode,
                parentSupervisorID: supervisorRow.parentSupervisorID,
              }
            : { agent: lastUser.agent, background: true, mode: "subagent", parentSupervisorID: undefined }
          : undefined
      const toolWhitelist = supervisorRow && Array.isArray(supervisorRow.tools) ? [...supervisorRow.tools] : undefined
      const tools = yield* SessionTools.resolve({
        agent,
        session,
        model,
        processor: handle,
        bypassAgentCheck: false,
        messages: input.msgs,
        promptOps: yield* ops(),
        askSupervisor,
        taskId: input.task_id,
        supervisorID: effectiveAgentID ?? "main",
        toolWhitelist,
      }).pipe(
        Effect.provideService(Plugin.Service, plugin),
        Effect.provideService(Permission.Service, permission),
        Effect.provideService(ToolRegistry.Service, registry),
        Effect.provideService(MCP.Service, mcp),
        Effect.provideService(Truncate.Service, truncate),
        Effect.provideService(RuntimeFlags.Service, flags),
        // Carry the registry so tool progress/completion touches this turn's own row (MiMo v0.1.12 session/projectors.ts:134-168).
        Effect.provideService(SupervisorRegistryService.Service, supervisorRegistry),
      )
      // All or nothing: a block naming a tool that is not resolved for this agent (unknown, or hidden by the
      // supervisor allowlist, which SessionTools.resolve applies) is not run. hasOwn: Object.prototype names
      // such as "constructor" are not tools.
      if (!input.calls.every((call) => Object.hasOwn(tools, call.name))) return undefined
      yield* Effect.logInfo("dsml:salvage", { "session.id": sessionID, calls: input.calls.length })
      const result = yield* handle.replay({
        toolCalls: input.calls.map((call, index) => ({
          toolCallId: `dsml_${lastAssistant.id}_${index}`,
          toolName: call.name,
          input: call.arguments,
        })),
        finishReason: "tool-calls",
        tools: tools as never,
        messages: [],
      })
      return result === "continue" ? ("continue" as const) : ("stop" as const)
    })

    // task_id: Ported from MiMo prompt.ts:2675 (runLoop task_id parameter).
    const runLoop: (
      sessionID: SessionID,
      agentID?: string,
      task_id?: string,
      steps?: number,
      token_cap?: number,
      wall_time_ms?: number,
      source?: "user" | "spawn" | "hook",
    ) => Effect.Effect<SessionV1.WithParts> =
      Effect.fn("SessionPrompt.run")(function* (
        sessionID: SessionID,
        agentID?: string,
        task_id?: string,
        steps?: number,
        token_cap?: number,
        wall_time_ms?: number,
        source?: "user" | "spawn" | "hook",
      ) {
        const ctx = yield* InstanceState.context
        const startedAt = Date.now()
        let structured: unknown
        let outputLengthContinuations = 0
        let structuredRetries = 0
        let uncommittedHintInjected = false
        let textLoopRecoveryAttempts = 0
        // MiMo 0.1.12 packages/opencode/src/session/prompt.ts:2860 (n-gram recovery counter).
        let textNgramRecoveryAttempts = 0
        // Bounded continuations after a transient/capacity failure that interrupted streamed output.
        let midstreamRecoveries = 0
        let step = 0
        const turnProgress = createTurnProgress()
        let textToolCallRetries = 0
        // Bounded retries for a degenerate end; fragment/repetition stay at one,
        // empty/think-only use the invalid-output continuation limit.
        // Follows MiMo v0.1.12 prompt.ts:3034-3056
        // (MIMOCODE_INVALID_OUTPUT_CONTINUATION_LIMIT, flag.ts:104) and the core
        // port at core/src/session/prompt.ts:1911-1960.
        let degenerateRetries = 0
        // Bounded empty/think-only continuations, counted separately so a fragment
        // retry does not consume the invalid-output budget.
        let invalidOutputContinuations = 0
        // Cues fired per user message in this loop call (sticky; see mergeMemoryCues).
        const memoryReminderCues = new Map<string, string[]>()
        // Bounded re-entry when work lands after this iteration's message read
        // but before the finish gate breaks. Each re-entry
        // consumes one arrival, so this cap is also the per-loop-call ceiling on
        // chained arrivals.
        const TAIL_RECHECK_CAP = 3
        let tailRechecks = 0
        const MIDSTREAM_RECOVERY_LIMIT = 3
        // Hordecode: tracks whether this user turn already produced usable output.
        let producedAnswerThisTurn = false
        // C4b: the degenerate retry below applies only to a step this loop call produced. A turn
        // that finished before runLoop was entered (an idle session woken by an inbox/supervisor
        // message) exits as before instead of starting a paid LLM retry on every wake.
        let entryAssistantID: string | undefined
        let entryAssistantCaptured = false
        const dropReplay = new Map<string, DegenerateKind>()
        let skipOverflowCheck = false
        const compactionGuard = CompactionGuard.make()
        // Bounded no-progress guard; departs from opencode 1.19.6 prompt.ts:1161-1167, opencode 2.5.0 core/src/session/runner/llm.ts:376-380 and MiMo 0.1.12 prompt.ts:3600-3612 (all unbounded when every step finishes).
        const windowTooSmall = Effect.fn("SessionPrompt.windowTooSmall")(function* (
          msgs: SessionV1.WithParts[],
          stepID: string,
          model?: unknown,
        ) {
          const stuck = CompactionGuard.overflowed(compactionGuard, msgs, stepID)
          if (stuck <= CompactionGuard.MAX_STUCK) return false
          // Hordecode D13: when the limit comes from compaction.max_context, name the key and value
          // instead of blaming the model window (the guard itself follows no reference).
          const window = model
            ? yield* config.get().pipe(
                Effect.map((cfg) => overflowContextWindow({ cfg: cfg as never, model: model as never })),
                Effect.catch(() => Effect.succeed(undefined)),
              )
            : undefined
          const error = new NamedError.Unknown({
            message:
              window?.source === "config"
                ? `The configured context limit is too small for the current system prompt and tools: compaction.max_context is ${window.effective} tokens (model window ${window.hard}), and the context is still over the limit right after compaction. Raise or remove compaction.max_context in config, or disable some tools.`
                : "The model's context window is too small for the current system prompt and tools: the context is still over the limit right after compaction. Use a model with a larger context window or disable some tools.",
          })
          yield* bus.publish(CompactionGuard.Failed, {
            sessionID,
            reason: "window",
            attempts: stuck - 1,
            message: error.data.message,
          })
          yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
          yield* Effect.logWarning("rl:exit", { "session.id": sessionID, site: "overflow:window" })
          return true
        })
        const session = yield* sessions.get(sessionID).pipe(Effect.orDie)

        // MiMo 0.1.12 packages/opencode/src/session/prompt.ts:3218-3254 (REMIND -> REPLAN escalation).
        const handleTextRepeat = Effect.fn("SessionPrompt.handleTextRepeat")(function* (lastUser: SessionV1.User) {
          const recoveryText = ngramRecoveryText(textNgramRecoveryAttempts)
          if (recoveryText === undefined) {
            const error = new NamedError.Unknown({
              message: `Text repetition detected: repeated n-grams after ${TEXT_NGRAM_MAX_RECOVERY} recovery attempts. Session terminated.`,
            }).toObject()
            yield* Effect.logWarning("text-ngram:terminate", { sessionID, attempts: textNgramRecoveryAttempts })
            yield* events.publish(Session.Event.Error, { sessionID, error })
            return false
          }
          textNgramRecoveryAttempts++
          const reentry = yield* sessions.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: lastUser.agent,
            agentID: lastUser.agentID,
            model: lastUser.model,
            tools: lastUser.tools,
            format: lastUser.format,
            time: { created: Date.now() },
          } satisfies SessionV1.User)
          yield* sessions.updatePart({
            id: PartID.ascending(),
            messageID: reentry.id,
            sessionID,
            type: "text",
            synthetic: true,
            text: recoveryText,
          } satisfies SessionV1.TextPart)
          yield* Effect.logInfo("text-ngram:recover", { sessionID, attempt: textNgramRecoveryAttempts - 1 })
          return true
        })

        // Task stop-condition gate (root session, main agent only): before honoring a stop, nudge
        // once per non-terminal task board with a synthetic user turn; after
        // MAX_TASK_GATE_MAIN_REACT nudges (1) warn, allow the stop and stay quiet for that same board.
        // Mirrors core/src/session/prompt.ts:1822-1870 (TaskGate.decide :1834).
        const taskGate = Effect.fn("SessionPrompt.taskGate")(function* (lastUser: SessionV1.User) {
          if ((agentID ?? "main") !== "main" || session.parentID) return false
          // Hordecode-own: a turn started by a peer message answers that message only;
          // nudging the user's open tasks from it started an unasked extra turn.
          if (String(lastUser.id).startsWith("msg_peer_")) return false
          const agent = yield* agents.get(lastUser.agent).pipe(Effect.orElseSucceed(() => undefined))
          if (agent && Permission.disabled(["task"], agent.permission).has("task")) return false
          if (lastUser.tools?.["task"] === false) return false

          const decision = yield* TaskGate.decide({
            session_id: sessionID,
            owner: undefined,
            reactCount: yield* taskGateState.get(sessionID),
            maxReact: MAX_TASK_GATE_MAIN_REACT,
            mode: "main",
          }).pipe(Effect.provideService(TaskRegistry.Service, taskRegistry))
          if ("error" in decision) {
            const message = `Cannot verify task gate: ${decision.error}. Stop blocked; task board is unavailable.`
            yield* Effect.logWarning(message, { "session.id": sessionID })
            yield* events
              .publish(Session.Event.Error, {
                sessionID,
                error: new NamedError.Unknown({ message }).toObject(),
              })
              .pipe(Effect.ignore)
            yield* bus.publish(TuiEvent.ToastShow, { message, variant: "error" }).pipe(Effect.ignore)
            return yield* Effect.die(new Error(message))
          }
          if (!decision.needReentry) {
            if (decision.capExceeded) {
              yield* Effect.logWarning("task gate hit cap; allowing stop", {
                "session.id": sessionID,
                incompleteTasks: decision.incompleteTasks,
              })
              // Hordecode-own: the agent stopped again over the same board after a nudge (user may have
              // asked to leave the tasks open); stay quiet for this exact set until it changes.
              yield* taskGateState.acknowledge(sessionID, decision.board)
            }
            yield* taskGateState.clear(sessionID)
            return false
          }
          if ((yield* taskGateState.acknowledged(sessionID)) === decision.board) return false
          yield* taskGateState.bump(sessionID)
          const reentry = yield* sessions.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: lastUser.agent,
            model: lastUser.model,
            tools: lastUser.tools,
            format: lastUser.format,
            time: { created: Date.now() },
          } satisfies SessionV1.User)
          yield* sessions.updatePart({
            id: PartID.ascending(),
            messageID: reentry.id,
            sessionID,
            type: "text",
            text: decision.reentryText,
            synthetic: true,
          } satisfies SessionV1.TextPart)
          return true
        })

        // memory-enforce.ts: env switches over config `memory.*` over the defaults.
        const enforce = memoryEnforceFlags((yield* config.get()).memory)
        // Opt-in: re-enter once when a stated rule was not recorded.
        const memoryStopGate = Effect.fn("SessionPrompt.memoryStopGate")(function* (lastUser: SessionV1.User) {
          if (!enforce.gate || (agentID ?? "main") !== "main" || session.parentID) return false
          if (lastUser.format?.type === "json_schema" || lastUser.tools?.["memory_add"] === false) return false
          const agent = yield* agents.get(lastUser.agent).pipe(Effect.orElseSucceed(() => undefined))
          if (agent && Permission.disabled(["memory_add"], agent.permission).has("memory_add")) return false
          const current = yield* MessageV2.filterCompactedEffect(sessionID, { agentID: "main" }).pipe(
            Effect.provideService(Database.Service, database),
          )
          const decision = memoryGate({
            messages: current,
            memoryRoot: Global.Path.memory,
            writable: isMemoryWriteEnabled(yield* config.get()),
          })
          if (!decision) return false
          const reentry = yield* sessions.updateMessage({
            id: MessageID.ascending(),
            role: "user",
            sessionID,
            agent: lastUser.agent,
            agentID: lastUser.agentID,
            model: lastUser.model,
            tools: lastUser.tools,
            time: { created: Date.now() },
          } satisfies SessionV1.User)
          yield* sessions.updatePart({
            id: PartID.ascending(),
            messageID: reentry.id,
            sessionID,
            type: "text",
            text: decision.text,
            synthetic: true,
          } satisfies SessionV1.TextPart)
          yield* Effect.logInfo("memory:gate", { "session.id": sessionID })
          return true
        })

        // session.parentID is the top-level signal here, not the agent persona name.
        const goalGate = Effect.fn("SessionPrompt.goalGate")(function* (lastUser: SessionV1.User) {
          if ((agentID ?? "main") !== "main" || session.parentID) return false
          if (!(yield* goal.get(sessionID))) return false
          const current = yield* MessageV2.filterCompactedEffect(sessionID, { agentID: "main" }).pipe(
            Effect.provideService(Database.Service, database),
          )
          const judged = current.findLast((m) => m.info.role === "assistant")
          const judge = Effect.fn("SessionPrompt.goalJudge")(function* (condition: string) {
            yield* status.set(sessionID, { type: "busy", message: "Checking the goal\u2026" })
            const model = yield* getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID)
            const agent = yield* agents.get(lastUser.agent)
            const result = yield* judgeGoal({ llm, model, user: lastUser, agent, sessionID, condition, messages: current })
            if (judged?.info.role === "assistant") {
              // Counted like the advisor's call: the usage rides on an ignored part of the judged message. The verdict
              // is stored with it, so a reopened session still shows why the agent went on or stopped.
              const usage = result.usage ? Session.getUsage({ model, usage: result.usage }) : undefined
              const verdict =
                "verdict" in result ? result.verdict : { ok: false, error: true, reason: result.failed }
              const outcome = verdict.ok
                ? "met"
                : "error" in verdict
                  ? "no answer"
                  : verdict.impossible
                    ? "impossible"
                    : "not met"
              const now = Date.now()
              yield* sessions
                .updatePart({
                  id: PartID.ascending(),
                  messageID: judged.info.id,
                  sessionID,
                  type: "text",
                  text: `Goal check, ${outcome}: ${verdict.reason}`,
                  synthetic: true,
                  ignored: true,
                  time: { start: now, end: now },
                  metadata: { goalCheck: { usage, verdict: { ...verdict, attempt: ((yield* goal.get(sessionID))?.react ?? 0) + 1 } } },
                } satisfies SessionV1.TextPart)
                .pipe(Effect.ignore)
              if (usage)
                yield* sessions.updateMessage({ ...judged.info, cost: judged.info.cost + usage.cost }).pipe(Effect.ignore)
            }
            return result
          })
          return yield* Goal.runGate({
            sessionID,
            // opencode MessageV2.User vs core MessageV2.User (required retryCount)
            lastUser: lastUser as unknown as Parameters<typeof Goal.runGate>[0]["lastUser"],
            judgedMessageID: judged?.info.id,
            judge,
          }).pipe(
            Effect.provideService(Goal.Service, goal),
            Effect.provideService(Bus.Service, bus),
            // opencode Session.Interface vs core Session.Interface
            Effect.provideService(CoreSessionService, sessions as unknown as CoreSessionInterface),
          )
        })

        // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1088 (before `while (true)` in runLoop)
        const contract = ContractGate.make({ sessionID, agentID, directory: ctx.directory, sessions, permission, agents, registry, db })

        while (true) {
          yield* status.set(sessionID, { type: "busy" })
          yield* Effect.logInfo("loop", { "session.id": sessionID, step })
          if (token_cap) {
            const usage = yield* database.db
              .select({
                input: SessionTable.tokens_input,
                output: SessionTable.tokens_output,
                reasoning: SessionTable.tokens_reasoning,
              })
              .from(SessionTable)
              .where(eq(SessionTable.id, sessionID))
              .get()
              .pipe(Effect.orDie)
            const used = (usage?.input ?? 0) + (usage?.output ?? 0) + (usage?.reasoning ?? 0)
            if (used >= token_cap) {
              yield* Effect.logWarning("prompt token cap reached", { "session.id": sessionID, used, token_cap })
              break
            }
          }
          if (wall_time_ms && Date.now() - startedAt >= wall_time_ms) {
            yield* Effect.logWarning("prompt wall time cap reached", {
              "session.id": sessionID,
              elapsed: Date.now() - startedAt,
              wall_time_ms,
            })
            break
          }

          // Drain inbox rows (e.g. supervisor/session sends) into a synthetic user
          // message so this iteration's finish-gate sees a new unanswered user
          // message instead of breaking. Mirrors v0.1.11 prompt.ts:2526.
          // inboxServiceRef is used instead of yielding Inbox.Service because
          // yielding it here corrupts runLoop's Effect type (see note above).
          const inbox = inboxServiceRef.current
          if (inbox) yield* inbox.drain(sessionID, agentID ?? "main").pipe(Effect.ignore)
          // Peer rows use the same synthetic-user path. The ref keeps
          // PeerMessage out of runLoop's Effect type; the poller wakes idle sessions.
          const peer = peerDrainRef.current
          if (peer) yield* peer.drain(sessionID, agentID ?? "main").pipe(Effect.ignore)

          let msgs = yield* MessageV2.filterCompactedEffect(sessionID, { agentID: agentID ?? "main" }).pipe(
            Effect.provideService(Database.Service, database),
          )
          // F4: the retry request drops the degenerate step's reasoning and payload text; stored rows stay.
          const replayable = (list: typeof msgs) =>
            dropReplay.size === 0
              ? list
              : list.map((m) => {
                  const kind = dropReplay.get(m.info.id)
                  if (!kind) return m
                  return {
                    ...m,
                    parts: m.parts.filter(
                      (part) =>
                        part.type !== "reasoning" &&
                        !(
                          part.type === "text" &&
                          (kind === "repetition" || isToolMarkupFragment(part.text.trim()))
                        ),
                    ),
                  }
                })
          yield* Effect.logDebug("rl:iter", {
            "session.id": sessionID,
            step,
            msgCount: msgs.length,
          })

          const { user: lastUser, assistant: lastAssistant, finished: lastFinished, tasks } = MessageV2.latest(msgs)

          if (!lastUser) throw new Error("No user message found in stream. This should never happen.")

          // A synthetic user message may omit agentID; use the loop's own agentID so the
          // memory/checkpoint gate cannot fail open for a subagent. (Same rule as the DSML
          // salvage path; effectiveAgentID does not exist at this runLoop scope otherwise.)
          const effectiveAgentID = agentID ?? lastUser.agentID

          // The effective step limit of THIS iteration, resolved once and before the cap
          // check below, so the two can never disagree: the last allowed step always
          // gets the forced text-only answer and the cap only fires after it. The agent
          // is the one of this iteration's last user message; a re-entry (task gate, goal
          // gate, contract gate, DSML retry) writes its user message with the same agent,
          // so the identity is stable across the loop.
          const agent = yield* agents.get(lastUser.agent)
          // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1178 (agent.steps ?? Infinity)
          // No default cap: the fallback is Infinity, matching upstream opencode
          // and MiMo 0.1.11. The hard ceiling only backstops a configured limit: with Infinity,
          // Math.max(STEP_LIMIT_CEILING, Infinity) is Infinity, so neither the cap nor the forced
          // text-only step fires.
          const maxSteps = resolveStepLimit({
            spawn: steps,
            agent: agent?.steps,
            global: (yield* config.get()).steps,
            fallback: Infinity,
          })

          if (step > Math.max(STEP_LIMIT_CEILING, maxSteps)) {
            yield* Effect.logWarning("rl:hard-cap breached, forcing exit", { "session.id": sessionID, step })
            break
          }
          // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1098 (after the lastUser check)
          const breached = yield* contract.envelope()
          yield* publishContract(sessionID)
          if (breached) break

          // SessionV1.Part has no "checkpoint" type (checkpoint parts live in core's V2
          // part system, invisible here) -- only compaction parts signal recovery.
          const usageRecovered =
            !!lastFinished &&
            msgs.some(
              (msg) => msg.info.id > lastFinished.id && msg.parts.some((part) => part.type === "compaction"),
            )

          const lastAssistantMsg = msgs.findLast(
            (msg) => msg.info.role === "assistant" && msg.info.id === lastAssistant?.id,
          )
          // C4b: snapshot the assistant already present when this loop started; only a later one
          // was produced by this call and is eligible for the degenerate retry.
          if (!entryAssistantCaptured) {
            entryAssistantID = lastAssistantMsg?.info.id
            entryAssistantCaptured = true
          }
          const producedThisLoop = lastAssistantMsg !== undefined && lastAssistantMsg.info.id !== entryAssistantID
          const person = msgs.findLast(
            (msg) => msg.info.role === "user" && msg.parts.some((part) => part.type === "text" && !part.synthetic),
          )
          if (
            turnProgress.exhausted({
              turnID: person?.info.id,
              message: producedThisLoop ? lastAssistantMsg : undefined,
            }) &&
            lastAssistant
          ) {
            const error = new NamedError.Unknown({
              message: `The turn was stopped: the last ${NO_PROGRESS_LIMIT} model steps brought nothing new. Send a message to continue.`,
            }).toObject()
            lastAssistant.error = error
            yield* sessions.updateMessage(lastAssistant)
            yield* events.publish(Session.Event.Error, { sessionID, error })
            yield* Effect.logWarning("rl:no-progress", { "session.id": sessionID, step })
            break
          }
          // Some providers return "stop" even when the assistant message contains
          // tool calls. Keep the loop running so tool results can be sent back to
          // the model, but ignore cleanup-marked interrupted orphans.
          const hasToolCalls =
            lastAssistantMsg?.parts.some(
              (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
            ) ?? false
          // Hordecode-own (opencode v1.19.6 and MiMo 0.1.12 only ask for text on the last step): a model or an endpoint
          // that ignores tool_choice "none" went on to the ceiling of 200 steps, at the person's cost. A message that
          // waits in the queue is still answered.
          if (
            lastAssistant &&
            step >= maxSteps &&
            hasToolCalls &&
            producedThisLoop &&
            lastAssistant.finish === "tool-calls" &&
            !lastAssistant.error &&
            lastAssistant.parentID === lastUser.id
          ) {
            const error = new NamedError.Unknown({
              message: `The turn was stopped at its limit of ${maxSteps} steps (setting "steps"). Send a message to continue.`,
            }).toObject()
            lastAssistant.error = error
            yield* sessions.updateMessage(lastAssistant)
            yield* events.publish(Session.Event.Error, { sessionID, error })
            yield* Effect.logInfo("rl:exit", { "session.id": sessionID, step, site: "steps:limit" })
            break
          }
          // Hordecode: snapshot before this message, then fold this message's output in.
          // A mid-stream close after the turn produced output must continue, not retry.
          const priorAnswer = producedAnswerThisTurn
          producedAnswerThisTurn =
            producedAnswerThisTurn ||
            hasToolCalls ||
            (lastAssistantMsg?.parts.some(
              (part) => part.type === "text" && !part.synthetic && !part.ignored && (part.text ?? "").trim().length > 0,
            ) ??
              false)
          // Hordecode: a finish-less stream is retried only when the turn has no usable
          // output yet; with output it continues the loop like an unknown finish always did.
          const finishless = lastAssistant?.finish === undefined || lastAssistant?.finish === "unknown"
          const lostCall =
            lastAssistantMsg !== undefined &&
            isLostCall({ finish: lastAssistant?.finish, parts: lastAssistantMsg.parts })
          const degenerate = lastAssistant
            ? degenerateStep({ finish: lastAssistant.finish, error: lastAssistant.error, parts: lastAssistantMsg?.parts ?? [] })
            : undefined

          if (
            // Hordecode: every non-tool-call terminal enters this block. Length drives the
            // output-length continuation; a finish-less empty turn drives the one retry.
            lastAssistant &&
            (lastAssistant.finish !== "tool-calls" || lostCall) &&
            !hasToolCalls &&
            lastAssistant.parentID === lastUser.id &&
            (!finishless || !priorAnswer)
          ) {
            const orphan = lastAssistantMsg?.parts.find(
              (part): part is SessionV1.ToolPart => part.type === "tool" && isOrphanedInterruptedTool(part),
            )
            if (orphan) {
              yield* Effect.logWarning("loop exit with orphaned interrupted tool", {
                "session.id": sessionID,
                messageID: lastAssistant.id,
                tool: orphan.tool,
                callID: orphan.callID,
              })
            }
            // DSML tool call written as the end of a normal stop (DeepSeek V3.2/V4 without structured calls).
            // Detection mirrors core/src/session/classify.ts:3b (classifyAssistantStep). FORK_DELTA: the retry
            // mirrors core/src/session/prompt.ts:1960-2003 (autoRetryTextToolCall, same retry cap flag and same
            // corrective reminder) used at core/src/session/prompt.ts:2234. Differences: the discarded turn is
            // marked UnknownError, because the v1 session error union has no TextToolCallError; on cap
            // exhaustion see the salvage/notice block below (HORDECODE_DSML_SALVAGE, HORDECODE_DSML_NOTICE).
            const dsmlToolCallStop =
              (lastAssistant.finish === "stop" || lostCall) &&
              !lastAssistant.error &&
              !lastAssistantMsg?.parts.some((part) => part.type === "tool") &&
              (lastAssistantMsg?.parts.some((part) => {
                if (part.type !== "text" || part.synthetic || part.ignored) return false
                const parsed = parseDsmlToolCalls(part.text)
                return parsed.complete && parsed.trailing && parsed.calls.length > 0
              }) ??
                false)
            // F4: a stop with no tool call whose payload is a stray tool-markup fragment or a
            // reasoning tail dominated by one repeated n-gram (session/degenerate-step.ts).
            // One retry per user turn, subagents included; the retry request drops this step's
            // reasoning and fragment (Addendum B), stored rows stay intact.
            const invalidOutputPolicy = resolveInvalidOutputPolicy({
              agentName: lastUser.agent,
              agentID: lastUser.agentID,
            })
            if (
              degenerate &&
              !dsmlToolCallStop &&
              (degenerate.kind === "empty" || degenerate.kind === "think-only"
                ? invalidOutputContinuations < Flag.HORDECODE_INVALID_OUTPUT_CONTINUATION_LIMIT
                : degenerateRetries === 0) &&
              lastAssistantMsg &&
              !lastAssistantMsg.parts.some((part) => part.type === "text" && part.metadata?.textNgramRepeat) &&
              producedThisLoop &&
              !(priorAnswer && (lastAssistant.finish === undefined || lastAssistant.finish === "unknown"))
            ) {
              if (degenerate.kind === "empty" || degenerate.kind === "think-only") invalidOutputContinuations++
              else degenerateRetries++
              dropReplay.set(lastAssistantMsg.info.id, degenerate.kind)
              const now = Date.now()
              yield* sessions
                .updatePart({
                  id: PartID.ascending(),
                  messageID: lastAssistant.id,
                  sessionID,
                  type: "text",
                  // F4b: name the cut reason in the row.
                  text:
                    degenerate.kind === "repetition"
                      ? "The model repeated itself; the step was stopped and retried once."
                      : degenerate.kind === "fragment" || degenerate.kind === "lost-call"
                        ? "The model ended the step without a tool call; retrying once."
                        : "The model returned no usable answer (reasoning only or empty); retrying once.",
                  synthetic: true,
                  ignored: true,
                  time: { start: now, end: now },
                  metadata: { degenerate: { kind: degenerate.kind } },
                })
                .pipe(Effect.ignore)
              yield* Effect.logInfo("degenerate:retry", { "session.id": sessionID, kind: degenerate.kind })
              const reentry = yield* sessions.updateMessage({
                id: MessageID.ascending(),
                role: "user",
                sessionID,
                agent: lastUser.agent,
                // F4: a reentry that drops agentID loses the supervisor row and tool allowlist.
                agentID: lastUser.agentID,
                model: lastUser.model,
                tools: lastUser.tools,
                format: lastUser.format,
                time: { created: Date.now() },
              } satisfies SessionV1.User)
              yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: reentry.id,
                sessionID,
                type: "text",
                synthetic: true,
                // F4c: name the actual cause; a retried step must not repeat the wrong instruction.
                text: [
                  "<system-reminder>",
                  degenerate.kind === "fragment"
                    ? "Your previous response ended with a stray tool-markup fragment and the tool call it was making was lost."
                    : degenerate.kind === "repetition"
                      ? "Your previous reasoning was repeating and the step was cut."
                      : degenerate.kind === "lost-call"
                      ? "Your previous response announced a tool call, but no call arrived."
                      : "Your previous response contained no usable answer (it had only reasoning, or was empty).",
                  degenerate.kind === "fragment"
                    ? "Re-issue it through the real tool channel; do not paste markup as text."
                    : degenerate.kind === "repetition"
                      ? "Continue the task from where it stopped; do not repeat the same reasoning."
                      : degenerate.kind === "lost-call"
                      ? "Make the call now, or finish the turn if the work is done; do not repeat the text you already wrote."
                      : invalidOutputPolicy === "checkpoint"
                        ? [
                            "Your checkpoint writer turn ended without a completion signal.",
                            "Do not answer or continue the parent session's task. Work only on the authorized checkpoint and memory paths already provided to you.",
                            "If any authorized edits remain, finish them now. If they are complete, call no more tools and reply exactly CHECKPOINT_COMPLETE.",
                          ].join("\n")
                        : "Provide a final answer to the user now, or call a valid tool to make progress on the task. Do not respond with only reasoning/thinking.",
                  "</system-reminder>",
                ].join("\n"),
              } satisfies SessionV1.TextPart)
              continue
            }
            if (
              degenerate &&
              invalidOutputContinuations >= Flag.HORDECODE_INVALID_OUTPUT_CONTINUATION_LIMIT &&
              (degenerate.kind === "empty" || degenerate.kind === "think-only") &&
              lastAssistantMsg
            ) {
              const error = new NamedError.Unknown({
                message: `Model returned no usable answer (reasoning only or empty) after ${invalidOutputContinuations} retries.`,
              }).toObject()
              lastAssistant.error = error
              yield* sessions.updateMessage(lastAssistant)
              yield* events.publish(Session.Event.Error, { sessionID, error })
              break
            }
            if (dsmlToolCallStop && textToolCallRetries < Flag.HORDECODE_TEXT_TOOL_CALL_RETRY_LIMIT) {
              textToolCallRetries++
              lastAssistant.error = new NamedError.Unknown({
                message: "Model emitted a tool call as text instead of a structured tool call.",
              }).toObject()
              yield* sessions.updateMessage(lastAssistant)
              yield* Effect.logInfo("dsml:retry", { "session.id": sessionID, attempt: textToolCallRetries })
              const reentry = yield* sessions.updateMessage({
                id: MessageID.ascending(),
                role: "user",
                sessionID,
                agent: lastUser.agent,
                // F4b: a DSML reentry keeps the agentID, or the supervisor row and tool allowlist are lost.
                agentID: lastUser.agentID,
                model: lastUser.model,
                tools: lastUser.tools,
                format: lastUser.format,
                time: { created: Date.now() },
              } satisfies SessionV1.User)
              yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: reentry.id,
                sessionID,
                type: "text",
                synthetic: true,
                text: [
                  "<system-reminder>",
                  "Your previous response wrote a tool call as plain text instead of invoking the tool.",
                  "Re-issue it through the real tool channel: emit a structured tool call, not text.",
                  "Do not paste the tool call as text again.",
                  "</system-reminder>",
                ].join("\n"),
              } satisfies SessionV1.TextPart)
              continue
            }
            if (dsmlToolCallStop && lastAssistant && lastAssistantMsg) {
              // Retry cap exhausted. FORK_ONLY: no upstream or MiMo counterpart (core/src/session/prompt.ts:1969
              // publishes a TextToolCallError and stops; this port keeps that end and adds salvage plus a notice).
              const text = lastAssistantMsg.parts.flatMap((part) =>
                part.type === "text" && !part.synthetic && !part.ignored ? [part.text] : [],
              )
              // The same part the trigger (dsmlToolCallStop) matched: complete, trailing, with calls.
              const calls = text
                .map(parseDsmlToolCalls)
                .find((parsed) => parsed.complete && parsed.trailing && parsed.calls.length > 0)?.calls
              const salvaged =
                Flag.HORDECODE_DSML_SALVAGE && calls && !DsmlSalvage.exhausted(sessionID)
                  ? yield* salvageDsmlCalls({ lastUser, lastAssistant, msgs, calls, agentID, task_id, session, step, steps }).pipe(
                      Effect.catchCause((cause) =>
                        Effect.logWarning("dsml:salvage failed", {
                          "session.id": sessionID,
                          error: Cause.pretty(cause),
                        }).pipe(Effect.as(undefined)),
                      ),
                    )
                  : undefined
              if (salvaged !== undefined) DsmlSalvage.record(sessionID)
              if (salvaged === "continue") continue
              if (salvaged === undefined && Flag.HORDECODE_DSML_NOTICE) {
                // Display only: an ignored text part on the assistant message. The message is not marked as an
                // error and no session error event is published, so what the model reads on the next prompt and
                // what clients treat as failure are exactly what they were without the notice.
                const text = Flag.HORDECODE_DSML_SALVAGE
                  ? "The model wrote a tool call as plain text after every retry and it could not be run, so this turn was stopped. Ask again or switch model."
                  : `The model wrote a tool call as plain text ${textToolCallRetries + 1} times and it was not run, so this turn was stopped. Ask again or switch model. Set HORDECODE_DSML_SALVAGE=1 to run such calls.`
                yield* sessions.updatePart({
                  id: PartID.ascending(),
                  messageID: lastAssistant.id,
                  sessionID,
                  type: "text",
                  text,
                  synthetic: true,
                  ignored: true,
                  time: { start: Date.now(), end: Date.now() },
                } satisfies SessionV1.TextPart)
                yield* Effect.logWarning("dsml:notice", { "session.id": sessionID, salvage: Flag.HORDECODE_DSML_SALVAGE })
              }
            }
            // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4418-4465 (autoContinueOutputLength)
            const outputLength = outputLengthAction({
              finish: lastAssistant.finish,
              error: lastAssistant.error,
              summary: lastAssistant.summary,
              hasClientTool:
                lastAssistantMsg?.parts.some(
                  // opencode 43a3de8ca (#74845): a discarded call is not a pending one, so the
                  // cut-off reply still gets its continuation.
                  (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
                ) ?? false,
              continuations: outputLengthContinuations,
              limit: Flag.HORDECODE_OUTPUT_LENGTH_CONTINUATION_LIMIT,
            })
            if (outputLength === "fail") {
              lastAssistant.error = new OutputLengthError({}).toObject()
              yield* sessions.updateMessage(lastAssistant)
              yield* events.publish(Session.Event.Error, { sessionID, error: lastAssistant.error })
            } else if (outputLength === "continue" && lastUser) {
              outputLengthContinuations++
              const msg = yield* sessions.updateMessage({
                id: MessageID.ascending(),
                role: "user",
                sessionID,
                agentID: lastUser.agentID,
                agent: lastUser.agent,
                model: lastUser.model,
                tools: lastUser.tools,
                format: lastUser.format,
                time: { created: Date.now() },
              })
              yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: msg.id,
                sessionID,
                type: "text",
                synthetic: true,
                text: outputLengthReminder(msgs),
              })
              continue
            }
            // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:6290-6352 (cross-step text loop)
            const turnStart = msgs.findLastIndex((message) => message.info.role === "user")
            const turnMessages = turnStart >= 0 ? msgs.slice(turnStart + 1) : msgs
            const textLoopBuffer = turnMessages
              .filter((message) => message.info.role === "assistant" && message.info.finish)
              .slice(-TEXT_LOOP_BUFFER_SIZE)
              .map((message) =>
                normalizeForLoopDetection(
                  message.parts
                    .flatMap((part) => (part.type === "text" && !part.synthetic ? [part.text] : []))
                    .join(" "),
                ),
              )
              .filter((text) => text.length > 0)
            const textLoop =
              degenerate || dsmlToolCallStop
                ? ({ stop: false, text: undefined } as const)
                : textLoopReminder(textLoopBuffer, textLoopRecoveryAttempts)
            if (textLoop.stop) {
              lastAssistant.error = new NamedError.Unknown({
                message: "Text loop detected after recovery attempts",
              }).toObject()
              yield* sessions.updateMessage(lastAssistant)
              yield* events.publish(Session.Event.Error, { sessionID, error: lastAssistant.error })
              break
            }
            if (textLoop.text && lastUser) {
              textLoopRecoveryAttempts++
              const msg = yield* sessions.updateMessage({
                id: MessageID.ascending(),
                role: "user",
                sessionID,
                agentID: lastUser.agentID,
                agent: lastUser.agent,
                model: lastUser.model,
                tools: lastUser.tools,
                format: lastUser.format,
                time: { created: Date.now() },
              })
              yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: msg.id,
                sessionID,
                type: "text",
                synthetic: true,
                text: textLoop.text,
              })
              continue
            }
            if (lastUser && (yield* taskGate(lastUser))) continue
            if (lastUser && (yield* memoryStopGate(lastUser))) continue
            // Goal stop-condition gate. This is the only site, as in MiMo 0.1.12 session/prompt.ts:2928: the loop
            // reaches it when an answer finished on its own.
            if (lastUser && (yield* goalGate(lastUser))) continue
            // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4332-4354 + session/prompt/uncommitted-hint.ts
            if (
              !uncommittedHintInjected &&
              source !== "spawn" &&
              source !== "hook" &&
              !session.parentID &&
              (agentID ?? "main") === "main" &&
              lastUser &&
              lastUser.format?.type !== "json_schema"
            ) {
              const cfg = yield* config.get()
              const enabled = cfg.experimental?.uncommitted_hint?.enabled === true
              const probe = enabled
                ? yield* Effect.promise(() => probeUncommittedGitStatus({ cwd: ctx.directory }))
                : { isRepo: false, status: "" }
              const decision = decideUncommittedHint({
                enabled,
                outcome: lastAssistant.error ? "error" : "completed",
                agentID: agentID ?? "main",
                hasDirectory: Boolean(ctx.directory),
                isGitRepo: probe.isRepo,
                dirty: isWorkingTreeDirty(probe.status),
                turnSource: source ?? "user",
              })
              if (decision.action === "inject") {
                uncommittedHintInjected = true
                const msg = yield* sessions.updateMessage({
                  id: MessageID.ascending(),
                  role: "user",
                  sessionID,
                  agentID: lastUser.agentID,
                  agent: lastUser.agent,
                  model: lastUser.model,
                  tools: lastUser.tools,
                  format: lastUser.format,
                  time: { created: Date.now() },
                })
                yield* sessions.updatePart({
                  id: PartID.ascending(),
                  messageID: msg.id,
                  sessionID,
                  type: "text",
                  synthetic: true,
                  text: buildHintText(probe.status),
                })
                continue
              }
            }
            // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1128 ("exiting loop" before `break`)
            if (lastUser && (yield* contract.stop(lastUser).pipe(Effect.tap(() => publishContract(sessionID))))) continue

            // Auto-dream/distill at the end of a root session. The trigger is
            // per exact directory and requires N completed sessions since the
            // last run; the prompt carries the code-generated scope. Skip the
            // auto sessions themselves: they are roots too, and interval 0
            // would otherwise spawn an unbounded chain.
            if (!session.parentID && !isSystemSession(session)) {
              const cfg = yield* config.get()
              const dreamTrigger = yield* shouldAutoDream(cfg, { directory: ctx.directory }).pipe(
                Effect.catch(() => Effect.succeed(false)),
              )
              const distillTrigger = yield* shouldAutoDistill(cfg, { directory: ctx.directory }).pipe(
                Effect.catch(() => Effect.succeed(false)),
              )
              if (dreamTrigger || distillTrigger) {
                const dreamScope = dreamTrigger
                  ? yield* buildDreamScope({
                      directory: ctx.directory,
                      projectID: ctx.project.id,
                      windowDays: 7,
                      mode: "auto",
                    })
                  : undefined
                const distillScope = distillTrigger
                  ? yield* buildDreamScope({
                      directory: ctx.directory,
                      projectID: ctx.project.id,
                      windowDays: 30,
                      mode: "auto",
                      assetDirs: yield* distillAssetDirs(),
                    })
                  : undefined
                const dreamMemoryFile = memoryPath((dreamScope ?? distillScope)!.projectKey)
                const mdl = { providerID: lastUser.model.providerID, modelID: lastUser.model.modelID }
                const reportAutoFailure = Effect.fnUntraced(function* (
                  label: "dream" | "distill",
                  runSessionID: SessionID | undefined,
                  days: number,
                  cause: Cause.Cause<unknown>,
                ) {
                  const squashed = Cause.squash(cause)
                  const reason = squashed instanceof Error ? squashed.message : String(squashed)
                  const failedTitle = label === "dream" ? AUTO_DREAM_FAILED_TITLE : AUTO_DISTILL_FAILED_TITLE
                  const next = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
                  if (runSessionID) {
                    yield* sessions.setTitle({ sessionID: runSessionID, title: failedTitle }).pipe(Effect.ignore)
                  }
                  yield* Effect.logError(`auto-${label} prompt failed`, { error: reason })
                  yield* events
                    .publish(Session.Event.Error, {
                      sessionID,
                      error: new NamedError.Unknown({
                        message: `Auto ${label} failed: ${reason}. Next auto retry: ${next}.`,
                      }).toObject(),
                    })
                    .pipe(Effect.ignore)
                })
                if (dreamTrigger) {
                  let runID: SessionID | undefined
                  yield* Effect.gen(function* () {
                    const s = yield* sessions.create({ title: AUTO_DREAM_RUNNING_TITLE })
                    runID = s.id
                    const outcome = yield* prompt({
                      sessionID: s.id,
                      agent: "dream",
                      model: mdl,
                      token_cap: cfg.dream?.token_cap ?? DREAM_TOKEN_CAP_DEFAULT,
                      wall_time_ms: cfg.dream?.wall_time_ms ?? DREAM_WALL_MS_DEFAULT,
                      parts: [
                        {
                          type: "text",
                          text: `${dreamScope!.block}\n\nCurrent project memory file (edit exactly this file): ${dreamMemoryFile}\n\n${DREAM_TASK}`,
                        },
                      ],
                    })
                    if (outcome && outcome.info.role === "assistant" && outcome.info.error) {
                      return yield* Effect.fail(new Error(JSON.stringify(outcome.info.error)))
                    }
                    yield* sessions.setTitle({ sessionID: s.id, title: AUTO_DREAM_TITLE }).pipe(Effect.ignore)
                  }).pipe(
                    Effect.catchCause((cause) =>
                      reportAutoFailure("dream", runID, cfg.dream?.interval_days ?? 7, cause),
                    ),
                    Effect.forkIn(scope),
                  )
                }
                if (distillTrigger) {
                  let runID: SessionID | undefined
                  yield* Effect.gen(function* () {
                    const s = yield* sessions.create({ title: AUTO_DISTILL_RUNNING_TITLE })
                    runID = s.id
                    const outcome = yield* prompt({
                      sessionID: s.id,
                      agent: "distill",
                      model: mdl,
                      token_cap: cfg.distill?.token_cap ?? DISTILL_TOKEN_CAP_DEFAULT,
                      wall_time_ms: cfg.distill?.wall_time_ms ?? DISTILL_WALL_MS_DEFAULT,
                      parts: [
                        {
                          type: "text",
                          text: `${distillScope!.block}\n\nCurrent project memory file (edit exactly this file): ${dreamMemoryFile}\n\n${DISTILL_TASK}`,
                        },
                      ],
                    })
                    if (outcome && outcome.info.role === "assistant" && outcome.info.error) {
                      return yield* Effect.fail(new Error(JSON.stringify(outcome.info.error)))
                    }
                    yield* sessions.setTitle({ sessionID: s.id, title: AUTO_DISTILL_TITLE }).pipe(Effect.ignore)
                  }).pipe(
                    Effect.catchCause((cause) =>
                      reportAutoFailure("distill", runID, cfg.distill?.interval_days ?? 30, cause),
                    ),
                    Effect.forkIn(scope),
                  )
                }
              }
            }

            // A summarize, inbox or peer request that lands
            // after this iteration's message read is invisible to the gate above and
            // was dropped until the next prompt. Re-check after every terminal
            // iteration so a chain of arrivals is drained, but cap the re-entries per
            // loop call: a flooded session must not keep one run alive forever. At the
            // cap the work stays pending for the next prompt, same as before.
            {
              const tailMsgs = yield* MessageV2.filterCompactedEffect(sessionID, { agentID: agentID ?? "main" }).pipe(
                Effect.provideService(Database.Service, database),
              )
              const tail = MessageV2.latest(tailMsgs)
              const tailInbox = inboxServiceRef.current
                ? yield* inboxServiceRef.current
                    .pending(sessionID, agentID ?? "main")
                    .pipe(Effect.orElseSucceed(() => false))
                : false
              const tailUser = tail.user !== undefined && tail.user.id !== lastUser.id
              const pending = tailInbox || tailUser || tail.tasks.length > 0
              if (pending && tailRechecks >= TAIL_RECHECK_CAP) {
                yield* Effect.logInfo("rl:tail-recheck-cap", {
                  "session.id": sessionID,
                  count: tailRechecks,
                })
              }
              if (pending && tailRechecks < TAIL_RECHECK_CAP) {
                tailRechecks++
                yield* Effect.logInfo("rl:tail-recheck", {
                  "session.id": sessionID,
                  inbox: tailInbox,
                  user: tailUser,
                  tasks: tail.tasks.length,
                })
                continue
              }
            }
            yield* Effect.logInfo("exiting loop", { "session.id": sessionID })
            yield* Effect.logInfo("rl:exit", { "session.id": sessionID, step, site: "finish-gate" })
            break
          }

          step++
          // Per-step turn heartbeat: only writer of turn_count; advances last_turn_time/time_updated so the orchestrator can tell progressing children from stalled ones. Safe 0-row no-op when no registry row exists.
          yield* supervisorRegistry.updateTurn(sessionID, agentID ?? "main").pipe(Effect.ignoreCause)
          // Title generation runs in its own fiber so the first model call is never
          // delayed by it (upstream 1.18.15 prompt.ts:1141-1147 forks it the same way).
          // Retried on steps 2-4 while the title is still the default, so a transient
          // provider failure at step 1 does not leave the placeholder for the whole
          // session. Stable orchestrator sessions keep their fixed title through
          // ensureTitle's stableRootTitle branch.
          if (step >= 1 && step <= 4) {
            const freshSession = yield* sessions.get(sessionID).pipe(Effect.orDie)
            if (Session.isDefaultTitle(freshSession.title)) {
              yield* title({
                session: freshSession,
                agent: lastUser.agent,
                modelID: lastUser.model.modelID,
                providerID: lastUser.model.providerID,
                history: msgs,
              }).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("title generation failed, will retry if still default", {
                    error: Cause.squash(cause),
                    step,
                    "session.id": sessionID,
                  }).pipe(
                    Effect.andThen(
                      bus
                        .publish(TuiEvent.ToastShow, {
                          message: "Title generation failed; continuing.",
                          variant: "warning",
                        })
                        .pipe(Effect.ignore),
                    ),
                  ),
                ),
                Effect.forkIn(scope),
              )
            }
          }

          const model = yield* getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID)
          const task = tasks.pop()

          if (task?.type === "subtask") {
            yield* handleSubtask({
              task,
              model,
              lastUser,
              sessionID,
              session,
              msgs,
              supervisorID: agentID ?? "main",
            })
            continue
          }

          // opencode 1.19.6 prompt.ts:1152 and MiMo 0.1.12 prompt.ts:3513 pass lastUser.id; the summary must bind to the message owning the compaction part.
          if (task?.type === "compaction") {
            const parentID = task.messageID
            const attempts = CompactionGuard.advance(compactionGuard, msgs, parentID)
            if (attempts > CompactionGuard.MAX_CONSECUTIVE) {
              yield* bus.publish(CompactionGuard.Failed, { sessionID, reason: "limit", attempts: attempts - 1 })
              yield* Effect.logWarning("rl:exit", { "session.id": sessionID, step, site: "compaction:limit" })
              break
            }
            const result = yield* compaction.process({
              messages: msgs,
              parentID,
              sessionID,
              // step > 1: /compact arrived while this loop was working; on an idle session it only compacts
              auto: task.auto || (step > 1 && workLeftOpen(msgs, parentID)),
              overflow: task.overflow,
            })
            if (result === "stop") {
              const failed = CompactionGuard.failure(
                yield* MessageV2.filterCompactedEffect(sessionID, { agentID: agentID ?? "main" }).pipe(Effect.provideService(Database.Service, database)),
              )
              if (failed) yield* bus.publish(CompactionGuard.Failed, { sessionID, reason: "error", attempts, ...failed })
              yield* Effect.logInfo("rl:exit", { "session.id": sessionID, step, site: "compaction:stop" })
              break
            }
            // MiMo 0.1.11 prompt.ts:398 resets the checkpoint threshold ladder only for a rebuild;
            // a compaction also replaces the history and shrinks the context, so re-arm it here
            // for the main agent only (the same scope the threshold ladder serves).
            if (!agentID || agentID === "main") yield* prune.resetThresholds(sessionID)
            continue
          }

          if (!agent) {
            const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
            const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
            const error = new NamedError.Unknown({ message: `Agent not found: "${lastUser.agent}".${hint}` })
            yield* events.publish(Session.Event.Error, { sessionID, error: error.toObject() })
            throw error
          }
          // Bounded-computation agents (title, summary, checkpoint-writer) are
          // exempt from context management -- they run with a small, fixed
          // context by design. Mirrors v0.1.11 prompt.ts:3538-3545
          // (bounded-computation agents design).
          const isBoundedComputation = agent?.native === true && agent?.hidden === true

          const capCfg = yield* config.get()
          // Hordecode: the spend caps of this tree and this installation, read before
          // every model call. Shared by the main path and the fork-agent path so a
          // background writer cannot spend past a cap the main turn already stops at.
          const spendCaps = () => spendCapsFor(sessionID, capCfg)
          // Hordecode: no checkpoint writer starts while a spend cap is over: it could only stop
          // at the cap (fork path below) and a stopped writer counts as a failure that retries on
          // the parent model and raises a notice (checkpoint.ts fallback).
          const overCap = (yield* spendCaps())?.breached !== undefined
          if (!overCap && !skipOverflowCheck && !usageRecovered && !isBoundedComputation && lastFinished && lastFinished.tokens) {
            const fireOps = yield* ops()
            yield* prune
              .fireCheckpoints({
                sessionID,
                model,
                tokens: lastFinished.tokens,
                promptOps: fireOps,
                agentID: lastUser.agentID,
              })
              .pipe(
                Effect.catchCause((cause) => {
                  if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
                  return Effect.logWarning("checkpoint check failed, continuing", {
                    error: Cause.squash(cause),
                    "session.id": sessionID,
                  }).pipe(
                    Effect.andThen(
                      bus
                        .publish(TuiEvent.ToastShow, {
                          message: "Checkpoint check failed; continuing.",
                          variant: "warning",
                        })
                        .pipe(Effect.ignore),
                    ),
                  )
                }),
              )
          }

          if (
            !skipOverflowCheck &&
            !usageRecovered &&
            !isBoundedComputation &&
            lastFinished &&
            lastFinished.summary !== true
          ) {
            const overflowNow = yield* compaction.isOverflow({ tokens: lastFinished.tokens, model }).pipe(
              Effect.catch(() => Effect.succeed(false)),
            )
            if (overflowNow) {
              if (yield* windowTooSmall(msgs, lastFinished.id, model)) break
              // Subagents don't have checkpoints (see checkpoint.ts:715 gate):
              // compact them directly, never attempt a checkpoint rebuild.
              if (lastUser.agentID && lastUser.agentID !== "main") {
                yield* compaction
                  .create({
                    sessionID,
                    agent: lastUser.agent,
                    model: { providerID: model.providerID, modelID: model.id },
                    auto: true,
                    agentID: lastUser.agentID,
                  })
                  .pipe(Effect.ignore)
                skipOverflowCheck = true
                continue
              }
              const attempt = yield* attemptRebuild({
                sessionID,
                msgs,
                agentID: lastUser.agentID,
                agent: lastUser.agent,
                model: { providerID: model.providerID, id: model.id },
                writerWaitMs: AUTO_WRITER_WAIT_MS,
                contextTokens: overflowContextTokens(lastFinished.tokens),
                usableLimit: overflowUsable({ cfg: (yield* config.get()) as never, model: model as never }),
                onWaitingForWriter: status
                  .set(sessionID, { type: "busy", message: "Writing checkpoint…" })
                  .pipe(Effect.catch(() => Effect.void)),
              })
            if (attempt === "rebuilt") {
              skipOverflowCheck = true
              continue
            }
            if (attempt === "writer-failed" || attempt === "memory-write-off" || attempt === "rebuild-insufficient") {
              yield* compaction
                .create({
                  sessionID,
                  agent: lastUser.agent,
                  model: { providerID: model.providerID, modelID: model.id },
                  auto: true,
                  agentID: lastUser.agentID,
                })
                .pipe(Effect.ignore)
              if (attempt === "memory-write-off") {
                yield* noticeMemoryWriteOffFallback(sessionID).pipe(Effect.ignore)
              }
              skipOverflowCheck = true
              continue
            }
            // "insert-failed": the checkpoint exists but the rebuild insert was
            // refused -- do NOT compact, fall through so the rest of the turn
            // still runs; the rebuild lands on the next overflow.
            }
          }
          skipOverflowCheck = false
          // See divergence note above (Infinity vs fork 100): agent.steps ?? Infinity in v0.1.11.
          // steps (subagent cap from spawn) wins over agent.steps, which wins over the global `steps`
          // config key, which wins over the default 100.
          // The effective limit was resolved at the top of this iteration, before the cap check.
          const isLastStep = step >= maxSteps
          const skillAgent = { ...agent, permission: [...Agent.runtimePermission(agent, session.permission)] }
          msgs = yield* SessionReminders.apply({
            messages: msgs,
            agent,
            session,
            memoryPaths: yield* supervisorRegistry.servesCheckpoint(sessionID, effectiveAgentID),
            // Hordecode: with writes off the paths reminder must not name a file that will never exist.
            memoryWritable: isMemoryWriteEnabled(yield* config.get()),
            // Port of MiMo 0.1.12 session/prompt.ts:923-927: the catalog is filtered by the rules a skill call
            // is checked against, so a namespace the session re-allows (pipeline steps) is listed.
            skills: yield* skill.available(skillAgent),
            skillCatalog: yield* skill.modelInvocable(skillAgent),
            maxDescription: (yield* config.get()).skill?.list_description_max,
            plan: Session.plan(session, ctx),
            model,
            mcpStatus: mcp.status({ wait: false }),
          }).pipe(
            Effect.provideService(RuntimeFlags.Service, flags),
            Effect.provideService(FSUtil.Service, fsys),
            Effect.provideService(Session.Service, sessions),
          )

          // Default on (memory-enforce.ts): attach project memory to the first turn. Persisted, so the
          // cached prefix stays stable across steps and the delivery can be counted.
          const projectMemoryDir = path.join(
            Global.Path.memory,
            "projects",
            projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory }),
          )
          // Opt-in (memory-traces.ts): the harness records this turn's failures, any session of the project.
          // observe: record only, the digest does not show them.
          if (enforce.record && !isBoundedComputation) {
            const observed = observeTraces(msgs)
            const written = yield* Effect.promise(() => recordTraces(projectMemoryDir, observed).catch(() => 0))
            if (written > 0) yield* Effect.logInfo("memory:traces", { "session.id": sessionID, written })
          }
          if (enforce.start && !session.parentID && agent.mode !== "subagent" && !isBoundedComputation) {
            const targetID = shouldInjectStartMemory(msgs, { reinject: enforce.reinject })
            const target = targetID ? msgs.find((m) => m.info.id === targetID) : undefined
            if (target) {
              const query = target.parts
                .flatMap((part) => (part.type === "text" && !part.synthetic ? [part.text] : []))
                .join("\n")
              const digest = yield* Effect.promise(() =>
                projectMemoryDigest({
                  dir: projectMemoryDir,
                  rank: enforce.rank,
                  query,
                  traces: enforce.traces ? 5 : undefined,
                  skipMain: target.parts.some((part) => part.type === "checkpoint"),
                }),
              )
              if (digest) {
                const part = yield* sessions.updatePart({
                  id: PartID.ascending(),
                  messageID: target.info.id,
                  sessionID: target.info.sessionID,
                  type: "text",
                  synthetic: true,
                  text: digest,
                } satisfies SessionV1.TextPart)
                target.parts.push(part)
                yield* Effect.logInfo("memory:start", {
                  "session.id": sessionID,
                  chars: digest.length,
                  boundary: target.parts.some((part) => part.type === "checkpoint" || part.type === "compaction"),
                })
              }
            }
          }

          // Opt-in memory.subagent_pack / HORDECODE_SUBAGENT_MEMORY_PACK (memory-enforce.ts subagentPackText): a delegated subagent's
          // first turn carries a <=300-token project pack and a read-only search cue. Persisted once.
          if (
            enforce.subagentPack &&
            session.parentID &&
            agent.mode === "subagent" &&
            !SYSTEM_SPAWNED_AGENT_TYPES.has(agent.name) &&
            !isBoundedComputation &&
            !msgs.some((m) => m.info.role === "assistant") &&
            !msgs.some((m) => m.parts.some((part) => part.type === "text" && part.text?.includes(SUBAGENT_PACK_MARKER)))
          ) {
            const target = msgs.findLast((m) => m.info.role === "user")
            if (target) {
              const brief = target.parts
                .flatMap((part) => (part.type === "text" && !part.synthetic ? [part.text] : []))
                .join("\n")
              const text = yield* Effect.promise(() => subagentPackText({ dir: projectMemoryDir, brief }))
              const part = yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: target.info.id,
                sessionID: target.info.sessionID,
                type: "text",
                synthetic: true,
                text,
              } satisfies SessionV1.TextPart)
              target.parts.push(part)
              yield* Effect.logInfo("memory:subagent-pack", { "session.id": sessionID, chars: text.length })
            }
          }

          // Opt-in (memory-enforce.ts): user rule sentences and MEMORY.md rules pinned on the latest
          // compaction or rebuild boundary, once per boundary, persisted.
          if (enforce.pin && !session.parentID && agent.mode !== "subagent" && !isBoundedComputation) {
            const boundary = msgs.findLast((m) =>
              m.parts.some((part) => part.type === "checkpoint" || part.type === "compaction"),
            )
            const targetID = boundary ? windowTarget(msgs, PIN_MARKER) : undefined
            if (boundary && targetID === boundary.info.id) {
              const all = yield* sessions.messages({ sessionID }).pipe(Effect.orElseSucceed(() => []))
              const userTexts = all
                .filter((m) => m.info.role === "user")
                .flatMap((m) => m.parts.flatMap((part) => (part.type === "text" && !part.synthetic ? [part.text] : [])))
              const memory = yield* Effect.promise(() =>
                fs.readFile(path.join(projectMemoryDir, "MEMORY.md"), "utf8").catch(() => ""),
              )
              const text = pinnedRulesText({ userTexts, memory })
              if (text) {
                const part = yield* sessions.updatePart({
                  id: PartID.ascending(),
                  messageID: boundary.info.id,
                  sessionID: boundary.info.sessionID,
                  type: "text",
                  synthetic: true,
                  text,
                } satisfies SessionV1.TextPart)
                boundary.parts.push(part)
                yield* Effect.logInfo("memory:pin", { "session.id": sessionID, chars: text.length })
              }
            }
          }

          // Opt-in (memory-enforce.ts): the MiMo 0.1.12 recall reminder, any agent. In memory only:
          // msgs is re-read each step. remind=window persists it once per context window instead.
          if (enforce.remind) {
            const target = enforce.remindWindow
              ? msgs.find((m) => m.info.id === windowTarget(msgs, "This session has memory at"))
              : msgs.findLast((m) => m.info.role === "user")
            if (
              target &&
              (yield* checkpoint.hasMemoryOrTasks(sessionID).pipe(Effect.catch(() => Effect.succeed(false))))
            ) {
              const style = (yield* config.get()).tool
              const reminder = {
                id: PartID.ascending(),
                messageID: target.info.id,
                sessionID: target.info.sessionID,
                type: "text" as const,
                synthetic: true,
                text: recallReminderText({
                  dir: path.join(Global.Path.memory, "sessions", sessionID),
                  supervisor: !Permission.disabled(["supervisor"], agent.permission).has("supervisor"),
                  taskShell: resolveInvocationStyle(style, "task") === "shell",
                  supervisorShell: resolveInvocationStyle(style, "supervisor") === "shell",
                }),
              }
              target.parts.push(
                enforce.remindWindow ? yield* sessions.updatePart(reminder satisfies SessionV1.TextPart) : reminder,
              )
              yield* Effect.logInfo("memory:remind", { "session.id": sessionID, step })
            }
          }

          // Ephemeral, never persisted, root primary only.
          if (!session.parentID && agent.mode !== "subagent" && !isBoundedComputation) {
            const target = msgs.findLast((m) => m.info.role === "user")
            const memoryReminder = target
              ? memoryTurnReminder({
                  messages: msgs,
                  user: target,
                  writable: isMemoryWriteEnabled(yield* config.get()),
                })
              : undefined
            if (memoryReminder && target) {
              // A cue already shown on another message of this loop call (e.g. the turn's own
              // message before a child-return notification) is not repeated.
              const shown = new Set(
                [...memoryReminderCues].flatMap(([id, cues]) => (id === target.info.id ? [] : cues)),
              )
              const fresh = memoryReminder.cues.filter((cue) => !shown.has(cue))
              if (fresh.length > 0)
                memoryReminderCues.set(target.info.id, mergeMemoryCues(memoryReminderCues.get(target.info.id), fresh))
            }
            // msgs is re-read every step: re-inject every reminder fired in this loop call.
            for (const message of msgs) {
              const cues = message.info.role === "user" ? memoryReminderCues.get(message.info.id) : undefined
              if (!cues) continue
              message.parts.push({
                id: PartID.ascending(),
                messageID: message.info.id,
                sessionID: message.info.sessionID,
                type: "text",
                synthetic: true,
                text: renderMemoryReminder(cues),
              })
            }
          }

          const msg: SessionV1.Assistant = {
            id: MessageID.ascending(),
            parentID: lastUser.id,
            role: "assistant",
            mode: agent.name,
            agent: agent.name,
            agentID: lastUser.agentID,
            variant: lastUser.model.variant,
            path: { cwd: ctx.directory, root: ctx.worktree },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            modelID: model.id,
            providerID: model.providerID,
            time: { created: Date.now() },
            sessionID,
          }
          yield* sessions.updateMessage(msg)

          // Hordecode: optional advisor (experimental.advisor, off by default; session/advisor/hook.ts).
          // When its trigger fires, a second model reviews the turn; admitted notes reach this step as a
          // synthetic reminder (reminders.ts pattern, not persisted) and the call's cost is added to msg.
          const cfgNow = yield* config.get()
          const advice = yield* Advisor.maybeAdvise({
            cfg: cfgNow.experimental?.advisor,
            step,
            messages: msgs,
            provider,
            llm,
            model,
            contextLimit: overflowUsable({ cfg: cfgNow as never, model: model as never }),
            user: lastUser,
            agent,
            sessionID,
            parentSessionID: session.parentID,
          }).pipe(
            Effect.catchCause((cause) => {
              if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
              const error = Cause.squash(cause)
              return Effect.logWarning("advisor failed, continuing", {
                error,
                "session.id": sessionID,
              }).pipe(
                Effect.andThen(
                  bus
                    .publish(TuiEvent.ToastShow, {
                      message: `Advisor review failed: ${errorMessage(error)}`,
                      variant: "warning",
                    })
                    .pipe(Effect.ignore),
                ),
                Effect.as(undefined),
              )
            }),
          )
          if (advice?.reminder) {
            const target = msgs.findLast((m) => m.info.role === "user")
            target?.parts.push({
              id: PartID.ascending(),
              messageID: target.info.id,
              sessionID: target.info.sessionID,
              type: "text",
              text: advice.reminder,
              synthetic: true,
            })
          }
          // The advisor call's usage rides on the persisted display part so the
          // session projector counts it and removes it with the message (revert).
          const advisorUsage =
            advice?.usage && advice.model ? Session.getUsage({ model: advice.model, usage: advice.usage }) : undefined
          if (advice) {
            // Shown to the user on this step's assistant message. Ignored parts are never replayed to
            // a model (message-v2.ts toModelMessages), so the model still sees the notes only once,
            // through the reminder above. Pattern: noticeMemoryWriteOffFallback in this file.
            const now = Date.now()
            yield* sessions
              .updatePart({
                id: PartID.ascending(),
                messageID: msg.id,
                sessionID: msg.sessionID,
                type: "text",
                text: AdvisorRun.renderDisplay(advice.notes, advice.reasons, advice.failed, advice.info),
                synthetic: true,
                ignored: true,
                time: { start: now, end: now },
                metadata: {
                  advisor: {
                    invoked: true,
                    notes: advice.notes,
                    reasons: advice.reasons,
                    failed: advice.failed,
                    // Model chain (hook.ts): which step served, whether it was a backup, models skipped for the session.
                    served: advice.served,
                    backup: advice.backup,
                    skipped: advice.skipped,
                    chain: advice.chain,
                    usage: advisorUsage,
                  },
                },
              })
              .pipe(Effect.ignore)
          }
          if (advisorUsage) {
            msg.cost += advisorUsage.cost
            yield* sessions.updateMessage(msg)
          }

          // FORK_ONLY: loop guard warning (session/loop-guard.ts). Warn only: the warning reaches the
          // model as a synthetic reminder on the next step and the user as an ignored display part.
          // The turn never stops, and the upstream doom-loop ask in processor.ts is unchanged.
          const loopGuard = yield* Effect.sync(() => LoopGuard.loopGuardFromMessages(msgs)).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning("loop guard failed, continuing", {
                    error: Cause.squash(cause),
                    "session.id": sessionID,
                  }).pipe(
                    Effect.andThen(
                      bus
                        .publish(TuiEvent.ToastShow, {
                          message: "Loop guard failed; continuing.",
                          variant: "warning",
                        })
                        .pipe(Effect.ignore),
                    ),
                    Effect.as(undefined as LoopGuard.LoopGuardWarning | undefined),
                  ),
            ),
          )
          if (loopGuard) {
            const target = msgs.findLast((m) => m.info.role === "user")
            target?.parts.push({
              id: PartID.ascending(),
              messageID: target.info.id,
              sessionID: target.info.sessionID,
              type: "text",
              text: loopGuard.warning,
              synthetic: true,
            })
            const now = Date.now()
            yield* sessions
              .updatePart({
                id: PartID.ascending(),
                messageID: msg.id,
                sessionID: msg.sessionID,
                type: "text",
                text: loopGuard.warning,
                synthetic: true,
                ignored: true,
                time: { start: now, end: now },
                metadata: { loopGuard: { tools: loopGuard.tools } },
              })
              .pipe(Effect.ignore)
          }

          // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:5333-5356 + session/prompt/loop-streak.ts
          const streakStart = msgs.findLastIndex((message) => message.info.role === "user")
          const streak = detectStreak(
            (streakStart >= 0 ? msgs.slice(streakStart + 1) : msgs).flatMap((message) =>
              message.info.role === "assistant"
                ? [{ id: message.info.id, key: streakKey(message.parts) }]
                : [],
            ),
          )
          if (streak) {
            const target = msgs.findLast((m) => m.info.role === "user")
            if (
              target &&
              !target.parts.some((part) => part.type === "text" && part.text?.includes("steps have been identical"))
            ) {
              target.parts.push({
                id: PartID.ascending(),
                messageID: target.info.id,
                sessionID: target.info.sessionID,
                type: "text",
                text: loopStreakReminder(LOOP_STREAK_TRIGGER_COUNT),
                synthetic: true,
              })
            }
          }

          const finalizeInterruptedAssistant = Effect.gen(function* () {
            if (msg.time.completed) return
            msg.error ??= MessageV2.fromError(new DOMException(abortReason(msg.sessionID), "AbortError"), {
              providerID: msg.providerID,
              aborted: true,
            })
            msg.time.completed = Date.now()
            yield* sessions.updateMessage(msg)
          })

          const handle = yield* processor
            .create({
              assistantMessage: msg,
              sessionID,
              model,
            })
            .pipe(Effect.onInterrupt(() => finalizeInterruptedAssistant))

          // Permission-ask routing reads the supervisor row (ported from MiMo prompt.ts:1253-1270,
          // askActor): a foreground `run` child is interactive and its asks surface in the parent
          // TUI, a `spawn` child is background and inherits the parent's grants. Before this the
          // row was ignored and every child session counted as background, so an `ask` rule in a
          // `run` subagent ended as a DeniedError with no prompt. A missing row (race, unregistered)
          // keeps the background default so a system agent cannot slip through as interactive.
          const supervisorRow = lastUser.agentID
            ? yield* supervisorRegistry.get(sessionID, lastUser.agentID).pipe(Effect.orElseSucceed(() => undefined))
            : undefined
          const askSupervisor: { agent: string; background: boolean; mode: string; parentSupervisorID?: string } | undefined =
            lastUser.agent && session.parentID
              ? supervisorRow
                ? {
                    agent: supervisorRow.agent,
                    background: supervisorRow.background,
                    mode: supervisorRow.mode,
                    parentSupervisorID: supervisorRow.parentSupervisorID,
                  }
                : { agent: lastUser.agent, background: true, mode: "subagent", parentSupervisorID: undefined }
              : undefined
          const outcome: "break" | "continue" = yield* Effect.gen(function* () {
            const lastUserMsg = msgs.findLast((m) => m.info.role === "user")
            const bypassAgentCheck = lastUserMsg?.parts.some((p) => p.type === "agent") ?? false
            const promptOps = yield* ops()
            // Per-supervisor tool allowlist from the supervisor row. Ported from MiMo
            // prompt.ts:1238-1244 (whitelistFor). A missing row or "INHERIT" means full access.
            const toolWhitelist =
              supervisorRow && Array.isArray(supervisorRow.tools) ? [...supervisorRow.tools] : undefined

            const tools = yield* SessionTools.resolve({
              agent,
              session,
              model,
              processor: handle,
              bypassAgentCheck,
              messages: msgs,
              promptOps,
              askSupervisor,
              // Ported from MiMo prompt.ts:1298 (taskId) and :1234-1244 (toolWhitelist).
              taskId: task_id,
              // Ported from MiMo prompt.ts:1297 (actorID: input.agentID); "main" for a top-level session.
              supervisorID: lastUser.agentID ?? "main",
              toolWhitelist,
            }).pipe(
              Effect.provideService(Plugin.Service, plugin),
              Effect.provideService(Permission.Service, permission),
              Effect.provideService(ToolRegistry.Service, registry),
              Effect.provideService(MCP.Service, mcp),
              Effect.provideService(Truncate.Service, truncate),
              Effect.provideService(RuntimeFlags.Service, flags),
              // Carry the registry so tool progress/completion touches this turn's own row (MiMo v0.1.12 session/projectors.ts:134-168).
              Effect.provideService(SupervisorRegistryService.Service, supervisorRegistry),
            )

            if (lastUser.format?.type === "json_schema") {
              tools["StructuredOutput"] = createStructuredOutputTool({
                schema: lastUser.format.schema,
                onSuccess(output) {
                  structured = output
                },
              })
            }

            if (step === 1)
              yield* summary.summarize({ sessionID, messageID: lastUser.id }).pipe(Effect.ignore, Effect.forkIn(scope))

            // Ported from MiMo 0.1.12 packages/opencode/src/session/prompt.ts:3772-3785.
            // Runs before the transform plugin, matching MiMo 0.1.12 :3787: the plugin sees wrapped text.
            if (step > 1) wrapSteeredUserMessages(msgs, lastFinished)

            yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })

            // Harness mode injection: detect harness agent and persist the mode block once
            // MiMo v0.1.11 session/prompt.ts:882-918
            const cfg = yield* config.get()
            const maxModeCfg = cfg.experimental?.maxMode
            yield* applyHarnessInjection(msgs as never, agent as never, cfg as never, ctx, sessions as never)

            // Bounded context for supervisor turns: a subagent/peer that is not
            // contextMode "full" only sees its own messages, not the full
            // growing parent session. Full-context supervisors keep the
            // undifferentiated full-session behavior until the real ForkContext
            // snapshot mechanism not yet implemented.
            const supervisorRecord = lastUser.agentID
              ? yield* supervisorRegistry.get(sessionID, lastUser.agentID).pipe(Effect.orElseSucceed(() => undefined))
              : undefined
            const boundedMsgs =
              lastUser.agentID &&
              supervisorRecord?.contextMode !== "full" &&
              supervisorRecord?.contextMode !== "fork"
                ? msgs.filter((m) => m.info.agentID === lastUser.agentID)
                : msgs

            // Fork-agent turn: full-context subagents/peers drive their turn
            // from the parent's ForkContext snapshot (captured at spawn by
            // Supervisor.getForkContext, see packages/supervisor/src/spawn.ts), not from
            // the undifferentiated growing parent session. Ported from the V2
            // runLoop (packages/core/src/session/prompt.ts) so the frozen
            // parent context not yet passed to child turns.
            // Fork reuses the full fork-agent turn.
            const isForkAgent =
              (supervisorRecord?.contextMode === "full" || supervisorRecord?.contextMode === "fork") &&
              (supervisorRecord.mode === "subagent" || supervisorRecord.mode === "peer")
            if (isForkAgent) {
              // Hordecode: fork agents (the checkpoint writer, full-context subagents) run
              // in the background and cannot ask; over a cap the turn ends with the budget
              // error and no model call (a writer spent after the cap).
              const forkSpend = yield* spendCaps()
              if (forkSpend?.breached) {
                const cap = forkSpend.breached
                const text =
                  cap.kind === "daily"
                    ? Budget.dailyStopText(cap.cost, cap.limit)
                    : Budget.budgetStopText(forkSpend.budget.spend, cap.limit)
                handle.message.error ??= MessageV2.fromError(new Error(text), {
                  providerID: handle.message.providerID,
                })
                handle.message.time.completed = Date.now()
                yield* sessions.updateMessage(handle.message)
                yield* Effect.logWarning("spend limit reached", {
                  "session.id": sessionID,
                  cap: cap.kind,
                  limit: cap.limit,
                  agent: agent.name,
                })
                return "break" as const
              }
              const forkCtxEffect = spawnRef.current?.getForkContext(lastUser.agentID!)
              const forkCtx = forkCtxEffect ? yield* forkCtxEffect : undefined
              if (!forkCtx) {
                yield* Effect.logWarning("fork agent runLoop: missing forkContext, failing supervisor", {
                  "session.id": sessionID,
                  agentID: lastUser.agentID,
                })
                yield* supervisorRegistry
                  .updateStatus(sessionID, lastUser.agentID!, {
                    status: "idle",
                    lastOutcome: "failure",
                    lastError: "missing fork context",
                  })
                  .pipe(Effect.ignore)
                return "break" as const
              }
              const ownNew = msgs.filter(
                (m) => m.info.id > forkCtx.watermarkMsgID && m.info.agentID === lastUser.agentID,
              )
              // F4: same replay filter on the fork path.
              const ownNewModelMsgs = yield* MessageV2.toModelMessagesEffect(replayable(ownNew), model)
              const forkModelMsgs = [...forkCtx.inheritedMessages, ...ownNewModelMsgs]
              // opencode/src/session/prompt.ts:1746 (opencode MessageV2.format) vs MaxMode.runMaxStep signature
              const format: { type: string } = lastUser.format ?? { type: "text" as const }
              const result = yield* (
                agent.name === MaxMode.MAX_MODE_AGENT && maxModeCfg !== undefined && format.type !== "json_schema"
                  ? MaxMode.runMaxStep({
                      handle,
                      llm,
                      candidates: maxModeCfg?.candidates ?? MaxMode.DEFAULT_CANDIDATES,
                      setStatus: (message: string | undefined) =>
                        message
                          ? status.set(sessionID, { type: "busy", message })
                          : status.set(sessionID, { type: "busy" }),
                      user: lastUser,
                      agent,
                      permission: forkCtx.parentPermission.map((p) => ({
                        permission: p.action,
                        pattern: p.resource,
                        action: p.effect,
                      })),
                      sessionID,
                      parentSessionID: session.parentID,
                      system: [],
                      prebuiltSystem: forkCtx.system,
                      prefixMessageCount: forkCtx.inheritedMessages.length,
                      messages: [
                        ...forkModelMsgs,
                        ...(isLastStep ? [{ role: "assistant" as const, content: MAX_STEPS_PROMPT }] : []),
                      ],
                      tools,
                      model,
                      toolChoice: normalizeToolChoiceForMeta(
                        model.providerID,
                        isLastStep ? ("none" as const) : format.type === "json_schema" ? ("required" as const) : undefined,
                      ),
                    }).pipe(
                      Effect.catchCause((cause) =>
                        Effect.logError("max mode step failed", { error: Cause.pretty(cause) }).pipe(
                          Effect.flatMap(() => Effect.failCause(cause)),
                        ),
                      ),
                    )
                  : handle.process({
                      user: lastUser,
                      agent,
                      permission: forkCtx.parentPermission.map((p) => ({
                        permission: p.action,
                        pattern: p.resource,
                        action: p.effect,
                      })),
                      sessionID,
                      parentSessionID: session.parentID,
                      system: [],
                      prebuiltSystem: forkCtx.system,
                      prefixMessageCount: forkCtx.inheritedMessages.length,
                      messages: [
                        ...forkModelMsgs,
                        ...(isLastStep ? [{ role: "assistant" as const, content: MAX_STEPS_PROMPT }] : []),
                      ],
                      tools,
                      // fork:false writers carry their own contract; fork:true leaves
                      // this undefined so the request mirrors the parent prefix.
                      toolSchema: forkCtx.toolSchema,
                      model,
                      toolChoice: normalizeToolChoiceForMeta(
                        model.providerID,
                        isLastStep ? ("none" as const) : format.type === "json_schema" ? ("required" as const) : undefined,
                      ),
                    })
              )

              if (structured !== undefined) {
                handle.message.structured = structured
                handle.message.finish = handle.message.finish ?? "stop"
                yield* sessions.updateMessage(handle.message)
                return "break" as const
              }
              if ((result as string) === "text-repeat") {
                // MiMo 0.1.12 packages/opencode/src/session/prompt.ts:3945 (recover, else stop).
                if (yield* handleTextRepeat(lastUser)) return "continue" as const
                return "break" as const
              }
              if (result === "stop") return "break" as const
              // Provider-signalled compact (fork's name for the "overflow" signal):
              // prefer checkpoint rebuild over compaction on the main path via the
              // same shared rebuildEnsuringCheckpoint helper the token-threshold
              // path and manual /rebuild use — so the compaction fallback stays
              // ONE condition, not three lookalikes. Ported from v0.1.11
              // prompt.ts:4160-4223.
              if (!isBoundedComputation && result === "compact") {
                // Same guard as the token-threshold site; follows no reference (see windowTooSmall). Errored steps stay with the CompactionGuard.advance limit.
                if (handle.message.finish && !handle.message.error && (yield* windowTooSmall(msgs, handle.message.id, model))) return "break" as const
                // Subagent overflow -> per-supervisor compaction. Insert a boundary
                // tagged with the subagent's agent_id; the next runLoop iteration
                // sees trimmed context. Gate must exclude "main" — see comment at
                // checkpoint.ts:715.
                if (lastUser.agentID && lastUser.agentID !== "main") {
                  yield* compaction
                    .create({
                      sessionID,
                      agent: lastUser.agent,
                      model: { providerID: model.providerID, modelID: model.id },
                      auto: true,
                      overflow: true,
                      agentID: lastUser.agentID,
                    })
                    .pipe(Effect.ignore)
                  skipOverflowCheck = true
                  return "continue" as const
                }

                // Main-agent provider-signalled overflow: prefer rebuild over
                // compaction.
                const justFinishedTokens = overflowContextTokens(handle.message.tokens)
                const attempt2: RebuildAttempt = yield* attemptRebuild({
                  sessionID,
                  msgs,
                  agentID: lastUser.agentID,
                  agent: lastUser.agent,
                  model: { providerID: model.providerID, id: model.id },
                  writerWaitMs: AUTO_WRITER_WAIT_MS,
                  // Freshness guard input: just-finished response tokens; unknown size (provider error, zero usage) rejects any stale boundary.
                  contextTokens: justFinishedTokens > 0 ? justFinishedTokens : Number.POSITIVE_INFINITY,
                  usableLimit: overflowUsable({ cfg: (yield* config.get()) as never, model: model as never }),
                  onWaitingForWriter: status
                    .set(sessionID, { type: "busy", message: "Writing checkpoint…" })
                    .pipe(Effect.catch(() => Effect.void)),
                })
                if (attempt2 === "rebuilt") {
                  skipOverflowCheck = true
                  return "continue" as const
                }

                // The writer ran and failed — not "no checkpoint" — or memory
                // writing is off and nothing was attempted.
                if (attempt2 === "writer-failed" || attempt2 === "memory-write-off" || attempt2 === "rebuild-insufficient") {
                  // THE single compaction fallback (see the token-threshold site).
                  yield* compaction
                    .create({
                      sessionID,
                      agent: lastUser.agent,
                      model: { providerID: model.providerID, modelID: model.id },
                      auto: true,
                      overflow: true,
                      agentID: lastUser.agentID,
                    })
                    .pipe(Effect.ignore)
                  // Same reason-split as the token-threshold site.
                  if (attempt2 === "memory-write-off")
                    yield* noticeMemoryWriteOffFallback(sessionID).pipe(Effect.ignore)
                  skipOverflowCheck = true
                }
                // "insert-failed" -> a checkpoint exists; must not compact.
              }
              return "continue" as const
            }
            const [env, instructions, mcpInstructions] = yield* Effect.all([
              sys.environment(model, agent, session.time.created),
              instruction.system().pipe(Effect.orDie),
              sys.mcp(agent, session.permission),
            ])
            // Surface which instruction files (CLAUDE.md, AGENTS.md, ...) were
            // loaded. Only for primary sessions (subagents would be noisy) and
            // once per session.
            if (!session.parentID && !instructionsNotified.has(sessionID)) {
              instructionsNotified.add(sessionID)
              const ctx = yield* InstanceState.context
              const paths = yield* instruction.systemPaths().pipe(Effect.orDie)
              // Relative to the session directory when the file lives under it
              // (a non-git directory has worktree "/", which would print the
              // whole path); otherwise relative to the worktree, then ~.
              const files = Array.from(paths, (p) => {
                const rel = path.relative(ctx.directory, p)
                if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel
                return Instruction.display(p, ctx.worktree)
              })
              if (files.length > 0) {
                yield* bus.publish(TuiEvent.InstructionsLoaded, { files }).pipe(Effect.ignore)
              }
            }
            const additions = [...env, ...instructions, ...(mcpInstructions ? [mcpInstructions] : [])]
            // FORK_DELTA: MEMPORT port of MiMo v0.1.16 session/llm.ts:324,357-371. Gate and
            // migration match the Hordecode equivalents (SupervisorRegistry.servesCheckpoint,
            // checkpoint-paths.migrateProjectMemory).
            const block = memoryInstructions({
              servesCheckpoint: yield* supervisorRegistry.servesCheckpoint(sessionID, effectiveAgentID),
              memoryRoot: Global.Path.memory,
              writable: isMemoryWriteEnabled(yield* config.get()),
            })
            if (block) {
              const memoryKey = projectMemoryKey({ projectID: ctx.project.id, directory: ctx.directory })
              yield* migrateProjectMemoryBestEffort(memoryKey)
            }
            // opencode/src/session/prompt.ts:1911 (opencode MessageV2.format) vs MaxMode.runMaxStep signature
            const format: { type: string } = lastUser.format ?? { type: "text" as const }
            if (format.type === "json_schema") additions.push(STRUCTURED_OUTPUT_SYSTEM_PROMPT)
            // Retry history drops the degenerate step's reasoning and payload text.
            const { system: prebuiltSystem, inheritedMessages: modelMsgs } = yield* buildLLMRequestPrefix({
              sessionID,
              agent,
              model,
              msgs: replayable(boundedMsgs),
              additions,
              permission: session.permission,
            }).pipe(Effect.provideService(LLM.Service, llm), Effect.provideService(ToolRegistry.Service, registry))
            ///4: check the session-tree spend before every model call, so an
            // overrun is at most the call already in flight. The ledger is the same
            // tree sum the TUI shows.
            // Hordecode: the daily cap joins it. Both are pre-call caps; the
            // one closest to its limit decides the breach, the reminder and the
            // raise, so a call cannot overrun either by more than one call.
            const spend = yield* spendCaps()
            if (spend) {
              const { budget, caps, breached } = spend
              if (breached) {
                const canAsk =
                  !(session.parentID && askSupervisor?.background) &&
                  !(session.permission ?? []).some(
                    (rule) => rule.permission === "question" && rule.action === "deny",
                  )
                const answer =
                  canAsk && Option.isSome(question)
                    ? yield* question.value
                        .ask({
                          sessionID,
                          questions: [Budget.spendQuestion(breached.kind, breached.cost, breached.limit)],
                        })
                        .pipe(Effect.orElseSucceed(() => []))
                    : []
                const choice = answer[0]?.[0]
                if (choice?.startsWith("Raise limit by $")) {
                  yield* Effect.logWarning("spend limit raised", {
                    "session.id": sessionID,
                    cap: breached.kind,
                    limit: breached.limit,
                    choice,
                  })
                  Budget.raiseLimit(breached.key, breached.limit, 5)
                } else {
                  const text =
                    breached.kind === "daily"
                      ? Budget.dailyStopText(breached.cost, breached.limit)
                      : Budget.budgetStopText(budget.spend, breached.limit)
                  // Hordecode: one notice per exhaustion. The first Stop at a limit records the
                  // budget error; a later asked-and-stopped turn at the same limit (also after
                  // reopen, read from the persisted history) ends without a second error line or
                  // toast. The answered question already tells the user the turn stopped.
                  // Only an asked-and-stopped turn is quiet: a session that cannot ask (headless run,
                  // background child) always records the error its parent reads.
                  const repeat =
                    choice === "Stop" &&
                    Budget.alreadyStopped(
                      msgs,
                      handle.message.id,
                      breached.kind,
                      breached.limit,
                      breached.kind === "daily" ? Budget.localDayStart(Date.now()) : undefined,
                    )
                  if (!repeat) {
                    handle.message.error ??= MessageV2.fromError(new Error(text), {
                      providerID: handle.message.providerID,
                    })
                  }
                  handle.message.time.completed = Date.now()
                  yield* sessions.updateMessage(handle.message)
                  // One notice per stop: session.error already shows the text as an error
                  // toast (tui app.tsx), so a second warning toast logged it twice.
                  if (!repeat) yield* events.publish(Session.Event.Error, { sessionID, error: handle.message.error })
                  yield* Effect.logWarning("spend limit reached", {
                    "session.id": sessionID,
                    cap: breached.kind,
                    limit: breached.limit,
                  })
                  return "break" as const
                }
              }
              const softRatio = cfg.limits?.soft_ratio ?? 0.8
              const soft = Budget.stricterCap(
                caps.filter((cap) => Budget.atLeast(cap.cost, cap.limit * softRatio)),
              )
              if (!breached && soft && Budget.claimReminder(soft.key, soft.limit)) {
                const text =
                  soft.kind === "daily"
                    ? Budget.dailyReminderText(soft.cost, soft.limit)
                    : Budget.softReminderText(budget.spend, soft.limit)
                modelMsgs.push({ role: "user", content: text })
                yield* bus
                  .publish(TuiEvent.ToastShow, { message: text, variant: "warning" })
                  .pipe(Effect.ignore)
              }
            }
            // max-mode ensemble (mirrors fork branch)
            const result = yield* (
              agent.name === MaxMode.MAX_MODE_AGENT && maxModeCfg !== undefined && format.type !== "json_schema"
                ? MaxMode.runMaxStep({
                    handle,
                    llm,
                    candidates: maxModeCfg?.candidates ?? MaxMode.DEFAULT_CANDIDATES,
                    setStatus: (message: string | undefined) =>
                      message
                        ? status.set(sessionID, { type: "busy", message })
                        : status.set(sessionID, { type: "busy" }),
                    user: lastUser,
                    agent,
                    permission: session.permission,
                    sessionID,
                    parentSessionID: session.parentID,
                    system: additions,
                    prebuiltSystem,
                    messages: [
                      ...modelMsgs,
                      ...(isLastStep ? [{ role: "assistant" as const, content: MAX_STEPS_PROMPT }] : []),
                    ],
                    tools,
                    model,
                    toolChoice: normalizeToolChoiceForMeta(
                      model.providerID,
                      isLastStep ? ("none" as const) : format.type === "json_schema" ? ("required" as const) : undefined,
                    ),
                  }).pipe(
                    Effect.catchCause((cause) =>
                      Effect.logError("max mode step failed", { error: Cause.pretty(cause) }).pipe(
                        Effect.flatMap(() => Effect.failCause(cause)),
                      ),
                    ),
                  )
                : handle.process({
                    user: lastUser,
                    agent,
                    permission: session.permission,
                    sessionID,
                    parentSessionID: session.parentID,
                    system: additions,
                    prebuiltSystem,
                    messages: [
                      ...modelMsgs,
                      ...(isLastStep ? [{ role: "assistant" as const, content: MAX_STEPS_PROMPT }] : []),
                    ],
                    tools,
                    model,
                    toolChoice: normalizeToolChoiceForMeta(
                      model.providerID,
                      isLastStep ? ("none" as const) : format.type === "json_schema" ? ("required" as const) : undefined,
                    ),
                  })
            )

            if (structured !== undefined) {
              handle.message.structured = structured
              handle.message.finish = handle.message.finish ?? "stop"
              yield* sessions.updateMessage(handle.message)
              return "break" as const
            }

            const finished = handle.message.finish && !["tool-calls", "unknown"].includes(handle.message.finish)
            if (finished && !handle.message.error) {
              // Surface any content-filter finish (e.g. Anthropic stop_reason:
              // refusal) as an error. These turns may have produced no visible
              // output at all — previously the session went idle silently — or
              // partial text that was cut off by the provider's filter.
              if (handle.message.finish === "content-filter") {
                handle.message.error = new SessionV1.ContentFilterError({
                  message: "The response was blocked by the provider's content filter",
                }).toObject()
                yield* sessions.updateMessage(handle.message)
                yield* events.publish(Session.Event.Error, { sessionID, error: handle.message.error })
                return "break" as const
              }
              if (format.type === "json_schema") {
                const action = structuredOutputAction({
                  formatType: format.type,
                  structured: handle.message.structured,
                  error: handle.message.error,
                  summary: handle.message.summary,
                  retries: structuredRetries,
                  retryCount:
                    lastUser.format?.type === "json_schema" ? (lastUser.format.retryCount ?? 2) : 2,
                })
                if (action === "continue") {
                  structuredRetries++
                  const msg = yield* sessions.updateMessage({
                    id: MessageID.ascending(),
                    role: "user",
                    sessionID,
                    agentID: lastUser.agentID,
                    agent: lastUser.agent,
                    model: lastUser.model,
                    tools: lastUser.tools,
                    format: lastUser.format,
                    time: { created: Date.now() },
                  })
                  yield* sessions.updatePart({
                    id: PartID.ascending(),
                    messageID: msg.id,
                    sessionID,
                    type: "text",
                    synthetic: true,
                    text: STRUCTURED_OUTPUT_REPAIR_REMINDER,
                  })
                  return "continue" as const
                }
                handle.message.error = new SessionV1.StructuredOutputError({
                  message: "Model did not produce structured output",
                  retries: structuredRetries,
                }).toObject()
                yield* sessions.updateMessage(handle.message)
                yield* events.publish(Session.Event.Error, { sessionID, error: handle.message.error })
                return "break" as const
              }
            }

            if ((result as string) === "text-repeat") {
              // MiMo 0.1.12 packages/opencode/src/session/prompt.ts:3945 (recover, else stop).
              if (yield* handleTextRepeat(lastUser)) return "continue" as const
              return "break" as const
            }
            if (result === "recover") {
              const recoveryError = handle.recoveryError
              if (!recoveryError || midstreamRecoveries >= MIDSTREAM_RECOVERY_LIMIT) {
                if (recoveryError) {
                  handle.message.error = recoveryError
                  yield* sessions.updateMessage(handle.message)
                  yield* events.publish(Session.Event.Error, { sessionID, error: recoveryError })
                }
                yield* status.set(sessionID, { type: "idle" })
                yield* Effect.logWarning("midstream:cap", { "session.id": sessionID, attempts: midstreamRecoveries })
                return "break" as const
              }
              midstreamRecoveries++
              const now = Date.now()
              yield* sessions
                .updatePart({
                  id: PartID.ascending(),
                  messageID: handle.message.id,
                  sessionID,
                  type: "text",
                  text: "The provider connection was interrupted mid-response; the partial output was kept and the step continues.",
                  synthetic: true,
                  ignored: true,
                  time: { start: now, end: now },
                  metadata: { midstreamRecovery: true },
                } satisfies SessionV1.TextPart)
                .pipe(Effect.ignore)
              const reentry = yield* sessions.updateMessage({
                id: MessageID.ascending(),
                role: "user",
                sessionID,
                agent: lastUser.agent,
                agentID: lastUser.agentID,
                model: lastUser.model,
                tools: lastUser.tools,
                format: lastUser.format,
                time: { created: Date.now() },
              } satisfies SessionV1.User)
              yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: reentry.id,
                sessionID,
                type: "text",
                synthetic: true,
                text: [
                  "<system-reminder>",
                  "Your previous response was interrupted by a transient provider error after output had already been streamed.",
                  "The partial text and any completed tool results from that step are preserved above.",
                  "Continue the task from where it stopped; do not repeat text that was already shown, and do not re-run tools whose results are already present.",
                  "</system-reminder>",
                ].join("\n"),
              } satisfies SessionV1.TextPart)
              yield* Effect.logInfo("midstream:continue", { "session.id": sessionID, attempt: midstreamRecoveries })
              // Short backoff (1 s, 2 s, 4 s) so a reset burst does not hit the provider
              // again at once; interruptible by abort like any other wait.
              yield* Effect.sleep(`${2 ** (midstreamRecoveries - 1)} seconds`)
              return "continue" as const
            }
            if (result === "stop") return "break" as const
            // Provider-signalled compact (fork's name for the "overflow" signal):
            // prefer checkpoint rebuild over compaction on the main path via the
            // same shared rebuildEnsuringCheckpoint helper the token-threshold
            // path and manual /rebuild use — so the compaction fallback stays
            // ONE condition, not three lookalikes. Ported from v0.1.11
            // prompt.ts:4160-4223.
            if (!isBoundedComputation && result === "compact") {
              // Same guard as the token-threshold site; follows no reference (see windowTooSmall). Errored steps stay with the CompactionGuard.advance limit.
              if (handle.message.finish && !handle.message.error && (yield* windowTooSmall(msgs, handle.message.id, model))) return "break" as const
              // Subagent overflow -> per-supervisor compaction. Insert a boundary
              // tagged with the subagent's agent_id; the next runLoop iteration
              // sees trimmed context. Gate must exclude "main" — see comment at
              // checkpoint.ts:715.
              if (lastUser.agentID && lastUser.agentID !== "main") {
                yield* compaction
                  .create({
                    sessionID,
                    agent: lastUser.agent,
                    model: { providerID: model.providerID, modelID: model.id },
                    auto: true,
                    overflow: true,
                    agentID: lastUser.agentID,
                  })
                  .pipe(Effect.ignore)
                skipOverflowCheck = true
                return "continue" as const
              }

              // Main-agent provider-signalled overflow: prefer rebuild over
              // compaction.
              const justFinishedTokens = overflowContextTokens(handle.message.tokens)
              const attempt2: RebuildAttempt = yield* attemptRebuild({
                sessionID,
                msgs,
                agentID: lastUser.agentID,
                agent: lastUser.agent,
                model: { providerID: model.providerID, id: model.id },
                writerWaitMs: AUTO_WRITER_WAIT_MS,
                // Freshness guard input: just-finished response tokens; unknown size (provider error, zero usage) rejects any stale boundary.
                contextTokens: justFinishedTokens > 0 ? justFinishedTokens : Number.POSITIVE_INFINITY,
                usableLimit: overflowUsable({ cfg: (yield* config.get()) as never, model: model as never }),
                onWaitingForWriter: status
                  .set(sessionID, { type: "busy", message: "Writing checkpoint…" })
                  .pipe(Effect.catch(() => Effect.void)),
              })
              if (attempt2 === "rebuilt") {
                skipOverflowCheck = true
                return "continue" as const
              }

              // The writer ran and failed — not "no checkpoint" — or memory
              // writing is off and nothing was attempted.
              if (attempt2 === "writer-failed" || attempt2 === "memory-write-off" || attempt2 === "rebuild-insufficient") {
                // THE single compaction fallback (see the token-threshold site).
                yield* compaction
                  .create({
                    sessionID,
                    agent: lastUser.agent,
                    model: { providerID: model.providerID, modelID: model.id },
                    auto: true,
                    overflow: true,
                    agentID: lastUser.agentID,
                  })
                  .pipe(Effect.ignore)
                // Same reason-split as the token-threshold site.
                if (attempt2 === "memory-write-off")
                  yield* noticeMemoryWriteOffFallback(sessionID).pipe(Effect.ignore)
                skipOverflowCheck = true
              }
              // "insert-failed" -> a checkpoint exists; must not compact.
            }
            return "continue" as const
          }).pipe(
            Effect.ensuring(instruction.clear(handle.message.id)),
            Effect.onInterrupt(() => finalizeInterruptedAssistant),
          )
          if (outcome === "break") {
            if (lastUser && (yield* taskGate(lastUser))) continue
            if (lastUser && (yield* memoryStopGate(lastUser))) continue
            // No goal check here: every "break" is a stop the agent did not choose (spend limit, refused permission,
            // provider error, repeat loop). Re-entering would work around it; the goal stays for the next turn.
            // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1334 (`if (outcome === "break") break`)
            if (lastUser && (yield* contract.stop(lastUser).pipe(Effect.tap(() => publishContract(sessionID))))) continue
            yield* Effect.logInfo("rl:exit", { "session.id": sessionID, step, site: "outcome:break" })
            break
          }
          // An explicit step budget (subagent spawn, PromptInput.steps) is a hard cap: once
          // the last allowed step has run, the loop ends even if the model asked for more
          // tools. agent.steps and the global `steps` config key stay soft limits (the last
          // step is only forced to text).
          // Fork-only: neither upstream nor MiMo 0.1.11 stops a loop on a spawn-level cap.
          if (steps !== undefined && isLastStep) {
            yield* Effect.logInfo("rl:exit", { "session.id": sessionID, step, site: "steps:cap" })
            break
          }
          continue
        }

        // MiMo 0.1.12 packages/opencode/src/session/prompt.ts:4353-4361 (prune call) + compaction.ts:190 (agent slice).
        yield* compaction.prune({ sessionID, agentID }).pipe(Effect.ignore, Effect.forkIn(scope))
        yield* Effect.logInfo("rl:return", { "session.id": sessionID, step })
        return yield* lastAssistant(sessionID, agentID)
      },
    )

    const loop: (input: LoopInput) => Effect.Effect<SessionV1.WithParts> = Effect.fn("SessionPrompt.loop")(function* (
      input: LoopInput,
    ) {
      const run = runLoop(input.sessionID, input.agentID, input.task_id, input.steps, input.token_cap, input.wall_time_ms, input.source)
      // Primary turns settle the auto-registered main supervisor row; child
      // supervisor turns are already settled by the spawner's runTurn.
      const work =
        (input.agentID ?? "main") === "main"
          ? runTurn(input.sessionID, "main", run, {
              failure: (value) => (value.info.role === "assistant" && value.info.error ? errorMessage(value.info.error) : undefined),
            }).pipe(Effect.provideService(SupervisorRegistryService.Service, supervisorRegistry))
          : run
      return yield* state.ensureRunning(
        input.sessionID,
        input.agentID ?? "main",
        lastAssistant(input.sessionID, input.agentID),
        work,
      ).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
          return Effect.gen(function* () {
            const ctx = yield* InstanceState.context
            const error = Cause.squash(cause)
            const message = errorMessage(error)
            yield* Effect.logError("loop failed, settling assistant message", {
              error: message,
              "session.id": input.sessionID,
            })
            const msgs = yield* sessions
              .messages({ sessionID: input.sessionID, agentID: input.agentID ?? "main" })
              .pipe(Effect.orElseSucceed(() => []))
            const unfinished = [...msgs]
              .reverse()
              .find((item) => item.info.role === "assistant" && !item.info.time.completed)
            if (unfinished?.info.role === "assistant") {
              const typed = MessageV2.fromError(error, { providerID: unfinished.info.providerID })
              const settled = unfinished.info.error ?? typed
              unfinished.info.error = settled
              unfinished.info.time.completed = Date.now()
              yield* sessions.updateMessage(unfinished.info)
              yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: settled }).pipe(Effect.ignore)
              yield* bus.publish(TuiEvent.ToastShow, { message: `Turn failed: ${message}`, variant: "error" }).pipe(Effect.ignore)
              return unfinished
            }
            const user = [...msgs].reverse().find((item) => item.info.role === "user")
            if (user?.info.role === "user") {
              const now = Date.now()
              const typed = MessageV2.fromError(error, { providerID: user.info.model.providerID })
              const assistant: SessionV1.Assistant = {
                id: MessageID.ascending(),
                parentID: user.info.id,
                role: "assistant",
                mode: user.info.agent,
                agent: user.info.agent,
                agentID: user.info.agentID,
                variant: user.info.model.variant,
                path: { cwd: ctx.directory, root: ctx.worktree },
                cost: 0,
                tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                modelID: user.info.model.modelID,
                providerID: user.info.model.providerID,
                time: { created: now, completed: now },
                sessionID: input.sessionID,
                error: typed,
              }
              const saved = yield* sessions.updateMessage(assistant)
              yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: saved.error ?? typed }).pipe(Effect.ignore)
              yield* bus.publish(TuiEvent.ToastShow, { message: `Turn failed: ${message}`, variant: "error" }).pipe(Effect.ignore)
              return { info: saved, parts: [] } satisfies SessionV1.WithParts
            }
            return yield* lastAssistant(input.sessionID, input.agentID)
          })
        }),
      )
    })

    const shell: (input: ShellInput) => Effect.Effect<SessionV1.WithParts, Session.BusyError> = Effect.fn(
      "SessionPrompt.shell",
    )(function* (input: ShellInput) {
      const ready = yield* Latch.make()
      return yield* state.startShell(input.sessionID, lastAssistant(input.sessionID), shellImpl(input, ready), ready)
    })

    const command = Effect.fn("SessionPrompt.command")(function* (input: CommandInput) {
      yield* Effect.logInfo("command", {
        "session.id": input.sessionID,
        command: input.command,
        agent: input.agent,
      })
      const cmd = yield* commands.get(input.command)
      if (!cmd) {
        const available = (yield* commands.list()).map((c) => c.name)
        const hint = available.length ? ` Available commands: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Command not found: "${input.command}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }
      const agentName = cmd.agent ?? input.agent

      // /goal — set or clear a session-level stop-condition goal.
      if (input.command === Command.Default.GOAL) {
        const condition = input.arguments.trim()
        if (condition === "" || condition === "clear" || condition === "reset") {
          yield* goal.clear(input.sessionID)
          return yield* prompt({
            sessionID: input.sessionID,
            messageID: input.messageID,
            agent: agentName,
            parts: [{ type: "text", text: "Goal cleared.", synthetic: true }],
            noReply: true,
          })
        }
        yield* goal.set(input.sessionID, condition)
      }

      // /rebuild — manual checkpoint rebuild on the spot, with no model turn.
      // Ported from MiMo v0.1.16 packages/cli/src/session/prompt.ts:6546-6688:
      // the shared helper covers the existing/fresh/no-checkpoint cases; a
      // manual rebuild inserts the boundary and returns to idle (no loop, no
      // fabricated user turn). Unlike MiMo, a failed writer does not compact:
      // the outcome is reported and the context is left unchanged (RB1 D1).
      if (input.command === Command.Default.REBUILD) {
        const msgs = yield* sessions
          .messages({ sessionID: input.sessionID, agentID: "main" })
          .pipe(Effect.catch(() => Effect.succeed([])))
        const lastUser = msgs.findLast((m) => m.info.role === "user")
        // Nothing to rebuild and nothing to return: fail instead of returning
        // an undefined message behind the WithParts contract.
        if (msgs.length === 0) return yield* Effect.die(new Error("Cannot rebuild a session with no messages"))
        const ref = yield* currentModel(input.sessionID)
        const model = yield* getModel(ref.providerID, ref.modelID, input.sessionID)
        const cfg = yield* config.get()
        const lastFinished = msgs.findLast(
          (m) => m.info.role === "assistant" && m.info.time.completed && m.info.summary !== true,
        )
        yield* status
          .set(input.sessionID, { type: "busy", message: "Rebuilding context\u2026" })
          .pipe(Effect.catch(() => Effect.void))
        const attempt = yield* attemptRebuild({
          sessionID: input.sessionID,
          msgs,
          // The boundary must live in the main message stream: the loop's
          // filterCompacted reads agent_id "main", so tagging it with the
          // session agent ("build") hides it and the prefix is never dropped.
          agentID: "main",
          agent: agentName ?? input.agent ?? "build",
          model: { providerID: model.providerID, id: model.id },
          writerWaitMs: MANUAL_WRITER_WAIT_MS,
          contextTokens:
            lastFinished?.info.role === "assistant" ? overflowContextTokens(lastFinished.info.tokens) : 0,
          usableLimit: overflowUsable({ cfg: cfg as never, model: model as never }),
          trigger: "rebuild",
          onWaitingForWriter: status
            .set(input.sessionID, { type: "busy", message: "Writing checkpoint\u2026" })
            .pipe(Effect.catch(() => Effect.void)),
        }).pipe(Effect.catch(() => Effect.succeed("insert-failed" as const)))
        const writerRunning =
          attempt === "writer-failed"
            ? yield* checkpoint.isWriterRunning(input.sessionID).pipe(Effect.catch(() => Effect.succeed(false)))
            : false
        const outcome = manualRebuildOutcome(attempt, writerRunning)
        const notice = manualRebuildNotice(outcome)
        yield* status.set(input.sessionID, { type: "idle" }).pipe(Effect.catch(() => Effect.void))
        const after =
          outcome === "rebuilt"
            ? yield* sessions
                .messages({ sessionID: input.sessionID, agentID: "main" })
                .pipe(Effect.catch(() => Effect.succeed([])))
            : msgs
        const boundary = after.findLast((m) => m.parts.some((p) => p.type === "checkpoint"))
        const result = boundary ?? lastUser ?? after[after.length - 1]
        if (result) {
          const now = Date.now()
          yield* sessions
            .updatePart({
              id: PartID.ascending(),
              messageID: result.info.id,
              sessionID: input.sessionID,
              type: "text",
              text: notice ?? "Context rebuilt from the latest checkpoint.",
              synthetic: true,
              ignored: true,
              time: { start: now, end: now },
              metadata: { rebuild: { outcome, at: now } },
            })
            .pipe(Effect.catch(() => Effect.void))
          yield* events.publish(Command.Event.Executed, {
            name: input.command,
            sessionID: input.sessionID,
            arguments: input.arguments,
            messageID: result.info.id,
          })
        }
        return result!
      }

      // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1370-1372 (after `agentName`, before `raw`)
      if (input.command === Command.Default.CONTRACT) {
        const reply = yield* ContractCommand.run({
          sessionID: input.sessionID,
          arguments: input.arguments,
          directory: (yield* InstanceState.context).directory,
          agent: agentName ?? input.agent ?? "build",
          sessions,
          permission,
          agents,
          registry,
          config,
        })
        yield* publishContract(input.sessionID, true)
        if (reply !== undefined) {
          const shown = yield* prompt({
            sessionID: input.sessionID,
            ...(reply.proceed ? {} : { messageID: input.messageID }),
            agent: agentName,
            parts: [{ type: "text", text: reply.text, synthetic: true }],
            noReply: true,
          })
          if (!reply.proceed) return shown
        }
      }

      const raw = input.arguments.match(argsRegex) ?? []
      const args = raw.map((arg) => arg.replace(quoteTrimRegex, ""))
      // An MCP prompt is fetched from its server here; its error is shown instead of sending an empty message.
      const templateCommand = yield* Effect.tryPromise({
        try: async () => cmd.template,
        catch: (error) => (error instanceof Error ? error.message : String(error)),
      }).pipe(
        Effect.catch((reason) =>
          Effect.gen(function* () {
            const error = new NamedError.Unknown({ message: `Command "${input.command}" failed: ${reason}` })
            yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
            throw error
          }),
        ),
      )

      const placeholders = templateCommand.match(placeholderRegex) ?? []
      let last = 0
      for (const item of placeholders) {
        const value = Number(item.slice(1))
        if (value > last) last = value
      }

      // opencode 1d5b54d (#69806): shell blocks come only from the template as written. Arguments are
      // substituted into each part after the blocks are found, so argument text never forms a block.
      const usesArgumentsPlaceholder = templateCommand.includes("$ARGUMENTS")
      const substitute = (value: string) =>
        value
          .replaceAll(placeholderRegex, (_, index) => {
            const position = Number(index)
            const argIndex = position - 1
            if (argIndex >= args.length) return ""
            if (position === last) return args.slice(argIndex).join(" ")
            return args[argIndex]
          })
          .replaceAll("$ARGUMENTS", input.arguments)
      const sources = ConfigMarkdown.shell(templateCommand).map(([, source]) => substitute(source))
      let outputs: string[] = []
      if (sources.length > 0) {
        const cfg = yield* config.get()
        // K6: the template text is config content, and a project config is project code.
        // Gate the snippets by the source that supplied this command's template. A denied
        // source leaves the snippets out; the rest of the template still reaches the model.
        const shellSource = Config.commandShellSource(cfg.code_origins, input.command)
        if (!Config.sourceMayRun(shellSource)) {
          if (shellSource !== undefined) TrustGate.warnDenied(shellSource)
        } else {
          // K6: a project-selected shell is gated like tool/shell.ts; denied falls back.
          const sh = promptShell(cfg)
          outputs = yield* Effect.promise(() =>
            Promise.all(sources.map(async (cmd) => (await Process.text([cmd], { shell: sh, nothrow: true })).text)),
          )
        }
      }
      let template = templateCommand
        .split(bashRegex)
        .map((part, index) => (index % 2 === 1 ? (outputs[(index - 1) / 2] ?? "") : substitute(part)))
        .join("")

      if (placeholders.length === 0 && !usesArgumentsPlaceholder && input.arguments.trim()) {
        template = template + "\n\n" + input.arguments
      }
      template = template.trim()

      const taskModel = yield* Effect.gen(function* () {
        if (cmd.model) {
          const cmdModel = yield* resolveModelValue(cmd.model, { command: input.command })
          if (cmdModel) return cmdModel
        }
        if (cmd.agent) {
          const cmdAgent = yield* agents.get(cmd.agent)
          const cmdModel = cmdAgent ? yield* agentModel(cmdAgent) : undefined
          if (cmdModel) return cmdModel
        }
        if (input.model) {
          const inputModel = yield* resolveModelValue(input.model, { command: input.command })
          if (inputModel) return inputModel
        }
        return yield* currentModel(input.sessionID)
      })

      yield* getModel(taskModel.providerID, taskModel.modelID, input.sessionID)

      const agent = agentName ? yield* agents.get(agentName) : yield* agents.defaultInfo()
      if (!agent) {
        const available = (yield* agents.list()).filter((a) => !a.hidden).map((a) => a.name)
        const hint = available.length ? ` Available agents: ${available.join(", ")}` : ""
        const error = new NamedError.Unknown({ message: `Agent not found: "${agentName}".${hint}` })
        yield* events.publish(Session.Event.Error, { sessionID: input.sessionID, error: error.toObject() })
        throw error
      }

      const templateParts = yield* resolvePromptParts(template)
      const scoped =
        input.command === "dream" || input.command === "distill"
          ? yield* sessions.get(input.sessionID).pipe(Effect.orDie)
          : undefined
      const dreamScope = scoped
        ? yield* buildDreamScope({
            directory: scoped.directory,
            projectID: scoped.projectID,
            windowDays: input.command === "distill" ? 30 : 7,
            mode: "manual",
            assetDirs: input.command === "distill" ? yield* distillAssetDirs() : undefined,
          })
        : undefined
      const dreamMemoryFile = dreamScope ? memoryPath(dreamScope.projectKey) : undefined
      if (dreamScope && dreamMemoryFile) {
        templateParts.unshift({
          type: "text",
          text: `${dreamScope.block}\n\nCurrent project memory file (edit exactly this file): ${dreamMemoryFile}`,
          synthetic: true,
        })
      }
      const inputFiles = new Set(
        input.parts?.filter((part) => new URL(part.url).protocol === "file:").map((part) => fileURLToPath(part.url)),
      )
      const uniqueTemplateParts = templateParts.filter(
        (part) => part.type !== "file" || !inputFiles.has(fileURLToPath(part.url)),
      )
      const isSubtask = (agent.mode === "subagent" && cmd.subtask !== false) || cmd.subtask === true
      const parts = isSubtask
        ? [
            {
              type: "subtask" as const,
              agent: agent.name,
              description: cmd.description ?? "",
              command: input.command,
              model: { providerID: taskModel.providerID, modelID: taskModel.modelID },
              prompt: templateParts.find((y) => y.type === "text")?.text ?? "",
            },
          ]
        : [...uniqueTemplateParts, ...(input.parts ?? [])]

      const userAgent = isSubtask ? (input.agent ?? (yield* agents.defaultInfo()).name) : agent.name
      const inputModel = input.model
        ? yield* resolveModelValue(input.model, { command: input.command })
        : undefined
      const userModel = isSubtask ? (inputModel ?? (yield* currentModel(input.sessionID))) : taskModel

      yield* plugin.trigger(
        "command.execute.before",
        { command: input.command, sessionID: input.sessionID, arguments: input.arguments },
        { parts },
      )

      // Hordecode: a manual /dream or /distill runs in its own root session, like the automatic
      // passes (auto path above, sessions.create + prompt with the curator agent). Run in place
      // (MiMo 0.1.11 command/index.ts:130-160, subtask false) it recorded the curator agent on the
      // user's session, which the session list then filed under System and opened read-only
      // The invoking session shows busy while the pass runs, gets a note naming
      // the pass session, and turns idle so a headless `horde run --command` returns.
      if (scoped && !isSubtask && !SYSTEM_SPAWNED_AGENT_TYPES.has(scoped.agent ?? "")) {
        const label = input.command
        // The curator agent is recorded at create, so the session list files it under System from its
        // first row, before the pass's first turn records the agent.
        const own = yield* sessions.create({ title: `Manual ${label} pass`, agent: agent.name }).pipe(Effect.orDie)
        yield* status.set(input.sessionID, { type: "busy", message: `Manual ${label} pass running in its System session` })
        const passResult = yield* prompt({
          sessionID: own.id,
          model: taskModel,
          agent: agent.name,
          parts,
          variant: input.variant,
        }).pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* prompt({
                sessionID: input.sessionID,
                agent: input.agent,
                parts: [
                  {
                    type: "text",
                    text: `Manual ${label} pass ran in its own session "${own.title}" (${own.id}); open it from /sessions under System.`,
                    synthetic: true,
                  },
                ],
                noReply: true,
              }).pipe(Effect.ignore)
              yield* status.set(input.sessionID, { type: "idle" }).pipe(Effect.ignore)
            }),
          ),
        )
        yield* events.publish(Command.Event.Executed, {
          name: input.command,
          sessionID: own.id,
          arguments: input.arguments,
          messageID: passResult.info.id,
        })
        return passResult
      }

      const result = yield* prompt({
        sessionID: input.sessionID,
        messageID: input.messageID,
        model: userModel,
        agent: userAgent,
        parts,
        variant: input.variant,
      })
      // No code spill after dream. Follows MiMo Code 0.1.12 dream.txt:137, which keeps
      // MEMORY.md size as a soft prompt target ("when possible").
      yield* events.publish(Command.Event.Executed, {
        name: input.command,
        sessionID: input.sessionID,
        arguments: input.arguments,
        messageID: result.info.id,
      })
      return result
    })

    const impl = Service.of({
      cancel,
      prompt,
      announceGoal,
      loop,
      shell,
      command,
      resolvePromptParts,
      predict,
      recap,
    })
    // opencode/src/session/prompt.ts:2273 (impl function signatures) vs inbox-ref.ts SessionPromptLoopRef
    const loopEntry: { loop: typeof impl.loop; prompt: typeof impl.prompt } = { loop: impl.loop, prompt: impl.prompt }
    sessionPromptRef.current = loopEntry as any
    const loopRef = sessionPromptRef.current!.loop
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (sessionPromptRef.current?.loop === loopRef) sessionPromptRef.current = undefined
      }),
    )
    defaultModelRef.current = { defaultModel: () => provider.defaultModel() }
    const dmRef = defaultModelRef.current
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (defaultModelRef.current === dmRef) defaultModelRef.current = undefined
      }),
    )
    return impl
  }),
)

const ModelRef = Schema.Struct({
  providerID: ProviderV2.ID,
  modelID: ModelV2.ID,
})

export const PromptInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  model: Schema.optional(ModelRef),
  agent: Schema.optional(Schema.String),
  agentID: Schema.optional(Schema.String),
  // Bound user-task id from the supervisor (spawn.ts:404). Ported from MiMo prompt.ts:4776-4777.
  task_id: Schema.optional(Schema.String),
  // Step cap for this loop; overrides agent.steps and the global `steps` config key.
  // Mirrors core/src/session/prompt.ts PromptInput.steps.
  steps: Schema.optional(Schema.Number),
  // Resource caps for background system jobs (dream/distill).
  token_cap: Schema.optional(Schema.Number),
  wall_time_ms: Schema.optional(Schema.Number),
  noReply: Schema.optional(Schema.Boolean),
  source: Schema.optional(Schema.Literals(["user", "spawn", "hook"])),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)).annotate({
    description:
      "@deprecated tools and permissions have been merged, you can set permissions on the session itself now",
  }),
  format: Schema.optional(SessionV1.Format),
  system: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  parts: Schema.Array(
    Schema.Union([
      SessionV1.TextPartInput,
      SessionV1.FilePartInput,
      SessionV1.AgentPartInput,
      SessionV1.SubtaskPartInput,
    ]).annotate({ discriminator: "type" }),
  ),
})
export type PromptInput = Schema.Schema.Type<typeof PromptInput>

export class LoopInput extends Schema.Class<LoopInput>("SessionPrompt.LoopInput")({
  sessionID: SessionID,
  agentID: Schema.optional(Schema.String),
  // Ported from MiMo prompt.ts:4842 (LoopInput.task_id).
  task_id: Schema.optional(Schema.String),
  // Mirrors core/src/session/prompt.ts LoopInput.steps.
  steps: Schema.optional(Schema.Number),
  token_cap: Schema.optional(Schema.Number),
  wall_time_ms: Schema.optional(Schema.Number),
  source: Schema.optional(Schema.Literals(["user", "spawn", "hook"])),
}) {}

export const ShellInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  agent: Schema.String,
  model: Schema.optional(ModelRef),
  command: Schema.String,
})
export type ShellInput = Schema.Schema.Type<typeof ShellInput>

export const CommandInput = Schema.Struct({
  messageID: Schema.optional(MessageID),
  sessionID: SessionID,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  arguments: Schema.String,
  command: Schema.String,
  variant: Schema.optional(Schema.String),
  // Inlined (no identifier annotation) to keep the original SDK output — the
  // PromptInput call site below references FilePartInput by ref via the
  // Schema export in message-v2.ts.
  parts: Schema.optional(
    Schema.Array(
      Schema.Union([
        Schema.Struct({
          id: Schema.optional(PartID),
          type: Schema.Literal("file"),
          mime: Schema.String,
          filename: Schema.optional(Schema.String),
          url: Schema.String,
          source: Schema.optional(SessionV1.FilePartSource),
        }),
      ]).annotate({ discriminator: "type" }),
    ),
  ),
})
export type CommandInput = Schema.Schema.Type<typeof CommandInput>

/** @internal Exported for testing */
export function createStructuredOutputTool(input: {
  schema: Record<string, any>
  onSuccess: (output: unknown) => void
}): AITool {
  // Remove $schema property if present (not needed for tool input)
  const { $schema: _, ...toolSchema } = input.schema

  return tool({
    description: STRUCTURED_OUTPUT_DESCRIPTION,
    inputSchema: jsonSchema(toolSchema as JSONSchema7),
    async execute(args) {
      // AI SDK validates args against inputSchema before calling execute()
      input.onSuccess(args)
      return {
        output: "Structured output captured successfully.",
        title: "Structured Output",
        metadata: { valid: true },
      }
    },
    toModelOutput({ output }) {
      return {
        type: "text",
        value: output.output,
      }
    },
  })
}
// K6: `shell` is an executable path. When the config source that set it is outside
// every trusted root the prompt paths must not run that interpreter. Same rule and
// warning as tool/shell.ts:975-980; a denied source falls back to the product default.
export function promptShell(cfg: { readonly shell?: string; readonly code_origins?: Config.CodeOrigins }): string {
  const source = cfg.code_origins?.shellSource
  const allowed = Config.sourceMayRun(source)
  if (!allowed && source !== undefined) TrustGate.warnDenied(source)
  return Shell.preferred(allowed ? cfg.shell : undefined)
}

const bashRegex = /!`([^`]+)`/g
// Match [Image N] as single token, quoted strings, or non-space sequences
const argsRegex = /(?:\[Image\s+\d+\]|"[^"]*"|'[^']*'|[^\s"']+)/gi
const placeholderRegex = /\$(\d+)/g
const quoteTrimRegex = /^["']|["']$/g

// Session title cleanup. Upstream: repos/opencode-1.19.4/packages/opencode/src/session/prompt.ts
// (title generation: think-block strip, first non-empty line). The fork adds: drop text up to an
// unpaired trailing </think>, strip a leading "Title:" label, strip matching surrounding quotes.
// Returns "" when nothing usable remains; the caller keeps the existing empty-result handling.
export function cleanSessionTitle(text: string): string {
  const withoutBlocks = text.replace(/<think>[\s\S]*?<\/think>\s*/g, "")
  const closeTag = withoutBlocks.lastIndexOf("</think>")
  const afterClose = closeTag === -1 ? withoutBlocks : withoutBlocks.slice(closeTag + "</think>".length)
  const line = afterClose
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  if (!line) return ""
  return line
    .replace(/^[\s"'*]*title\s*:[\s"'*]*/i, "")
    .replace(/^(["'])([\s\S]*)\1$/, "$2")
    .trim()
}

const TaskGateStateNode = LayerNode.make({
  service: TaskGateState.Service,
  layer: TaskGateState.defaultLayer,
  deps: [],
})

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [
    SessionStatus.node,
    Session.node,
    Agent.node,
    Provider.node,
    SessionProcessor.node,
    SessionCompaction.node,
    Plugin.node,
    Command.node,
    Config.node,
    Permission.node,
    FSUtil.node,
    MCP.node,
    LSP.node,
    ToolRegistry.node,
    Truncate.node,
    Image.node,
    CrossSpawnSpawner.node,
    Instruction.node,
    SessionRunState.node,
    SessionRevert.node,
    SessionSummary.node,
    SystemPrompt.node,
    Skill.node,
    LLM.node,
    EventV2Bridge.node,
    RuntimeFlags.node,
    Database.node,
    GoalNode,
    BusNode,
    SupervisorRegistryNode,
    TaskGateStateNode,
    TaskRegistryNode,
    SessionCheckpointNode,
    SessionPruneNode,
  ],
})

export * as SessionPrompt from "./prompt"
