import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import path from "path"
import { SessionV1 } from "@opencode-ai/core/v1/session"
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
import { SessionCompaction } from "./compaction"
import * as ModelValue from "./model-value"
import * as Advisor from "./advisor/hook"
import * as AdvisorRun from "./advisor/run"
import * as LoopGuard from "./loop-guard"
// F4: detector for a stop that ended without the tool call it was making.
import { FRAGMENT_MAX, degenerateStep, isToolMarkupFragment, type DegenerateKind } from "./degenerate-step"
import { CompactionGuard } from "./compaction-guard"
import { SystemPrompt } from "./system"
import { Instruction } from "./instruction"
import { Plugin } from "../plugin"
import { MAX_STEPS_PROMPT } from "@opencode-ai/core/session/runner/max-steps"
import { resolveStepLimit, STEP_LIMIT_CEILING } from "@opencode-ai/core/session/step-budget"
import { resolveInvalidOutputPolicy } from "@opencode-ai/agent/config"
import { applyHarnessInjection } from "@opencode-ai/core/session/harness-injection"
import * as MaxMode from "./max-mode"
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
import { memoryPath, metaDir, projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
import { Global } from "@opencode-ai/core/global"
import { memoryInstructions } from "./memory-instructions"
import { buildDreamScope } from "@opencode-ai/core/session/dream-scope"
import { Memory } from "@opencode-ai/memory"
import { node as EmbeddingNode } from "@opencode-ai/memory/embedding/service"
import { node as VectorStoreNode } from "@opencode-ai/memory/embedding/vector-store"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { TaskGate, MAX_TASK_GATE_MAIN_REACT } from "@opencode-ai/task/gate"
import { TaskGateState } from "@opencode-ai/task/gate-state"
// FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:27-35 (import block)
import * as ContractGate from "./contract/gate"
import * as ContractCommand from "./contract/command"
import { ConfigMarkdown } from "@/config/markdown"
import { SessionSummary } from "./summary"
import { NamedError } from "@opencode-ai/core/util/error"
import { SessionProcessor } from "./processor"
import { Tool } from "@/tool/tool"
import { Permission } from "@/permission"
import { SessionStatus } from "./status"
import { LLM } from "./llm"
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
import { EventV2 } from "@opencode-ai/core/event"
import { Database } from "@opencode-ai/core/database/database"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { eq } from "drizzle-orm"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { SessionReminders } from "./reminders"
import { outputLengthAction } from "./output-length"
import { structuredOutputAction } from "./structured-output-repair"
import { subagentWaitAction, subagentWaitReminder } from "./subagent-wait"
import {
  buildHintText,
  decideUncommittedHint,
  isWorkingTreeDirty,
  probeUncommittedGitStatus,
} from "./uncommitted-hint"
import {
  LOOP_STREAK_MAX_SPAN,
  LOOP_STREAK_TRIGGER_COUNT,
  applyAllPersistedCrops,
  cropMetadata,
  cropMessagesForStreak,
  detectStreak,
  streakKey,
} from "./loop-streak"
import { textLoopReminder } from "./text-loop"
import {
  normalizeForLoopDetection,
  TEXT_LOOP_BUFFER_SIZE,
} from "@opencode-ai/core/session/prompt/text-loop-recovery"
import { OutputLengthError } from "./message-error"
import {
  loopStreakReminder,
  OUTPUT_LENGTH_REMINDER,
  STRUCTURED_OUTPUT_REPAIR_REMINDER,
} from "@opencode-ai/core/session/prompt/reminder-texts"
import { SessionTools, hasMcpDeferralMarker, wasMcpDeferred } from "./tools"
import * as DsmlSalvage from "./dsml-salvage"
import { LLMEvent } from "@opencode-ai/llm"
import { Goal } from "@opencode-ai/core/session/goal"
import { SessionCheckpoint, migrateProjectMemoryBestEffort } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { contextTokens as overflowContextTokens, usable as overflowUsable } from "@opencode-ai/core/session/overflow"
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
} from "@opencode-ai/core/session/auto-dream"

const DREAM_TOKEN_CAP_DEFAULT = 200_000
const DREAM_WALL_MS_DEFAULT = 900_000
const DISTILL_TOKEN_CAP_DEFAULT = 200_000
const DISTILL_WALL_MS_DEFAULT = 900_000
import { Bus } from "@opencode-ai/bus"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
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
  onWaitingForWriter?: Effect.Effect<void>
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
        })
        .pipe(Effect.catch(() => Effect.succeed("skipped")))
    }
    if (input.onWaitingForWriter) yield* input.onWaitingForWriter
    yield* deps.checkpoint
      .waitForWriter(input.sessionID)
      .pipe(Effect.timeout(input.writerWaitMs), Effect.catch(() => Effect.succeed("failure")))
    return yield* deps.checkpoint.lastBoundary(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
  })

  // Step 1: an existing checkpoint that can bound the turn.
  const hasCP = yield* deps.checkpoint.hasCheckpoint(input.sessionID).pipe(Effect.catch(() => Effect.succeed(false)))
  const existing = hasCP
    ? yield* deps.checkpoint.lastBoundary(input.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
    : undefined
  if (existing && (yield* fits(existing, input.msgs))) {
    if (yield* rebuild()) return "rebuilt" as const
    return "insert-failed" as const
  }

  // Step 2: the existing checkpoint (if any) cannot bound the turn. Start or
  // wait for a writer within the existing wait: a fresher boundary may cover
  // more history and fit. If it still cannot, fall back to plain compaction.
  const fresh = yield* ensureFreshBoundary()
  if (!fresh) return "writer-failed" as const
  if (fresh !== existing) {
    const current = yield* MessageV2.filterCompactedEffect(input.sessionID).pipe(
      Effect.provideService(Database.Service, deps.database),
      Effect.catch(() => Effect.succeed(input.msgs)),
    )
    if (yield* fits(fresh, current)) {
      // J ruling [4] = I2-D6, reports/0.1.6/i2-b1-rebuild-boundary.md:219:
      // fit and insert from the same window; the caller's slice may predate
      // the fresh boundary, so rebuildFromCheckpoint would miss its time.
      if (yield* rebuild(current)) return "rebuilt" as const
      return "insert-failed" as const
    }
  }
  return "rebuild-insufficient" as const
})

// Manual /rebuild outcome. Ported from MiMo v0.1.16
// packages/cli/src/session/prompt.ts:6546-6688, with the coordinator decision
// (RB1 D1) that a failed writer does NOT compact: the context is left unchanged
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
    const supervisorRegistry = yield* SupervisorRegistryService.Service
    const checkpoint = yield* SessionCheckpoint.Service
    const prune = yield* SessionPrune.Service
    const instructionsNotified = new Set<SessionID>()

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
        // Build system array byte-equal to parent runLoop (lines 1889-1913):
        // env, instructions (spread directly, already string[]), mcp, skills.
        const [skills, env, instructions, mcpInstructions] = yield* Effect.all([
          sys.skills(ag),
          sys.environment(model),
          instruction.system().pipe(Effect.orDie),
          sys.mcp(ag, captureSession.permission),
        ]).pipe(
          Effect.catchCause(() => Effect.succeed([undefined, [] as string[], [] as string[], undefined] as const)),
        )
        const system = [
          ...env,
          ...instructions,
          ...(mcpInstructions ? [mcpInstructions] : []),
          ...(skills ? [skills] : []),
        ]
        // Build inherited messages (first part of LLM request prefix).
        const inheritedMessages = yield* MessageV2.toModelMessagesEffect(input.msgs as SessionV1.WithParts[], model).pipe(
          Effect.catchCause(() => Effect.succeed([] as ModelMessage[])),
        )
        // Build definition-only tools from registry (never dispatched by fork, per
        // MiMo prompt.ts:3787-3788; schema parity is consequence of checkpoint-writer
        // having no toolAllowlist). Capture covers registry tools only; MCP resources
        // are not included (open decision).
        const registryTools = yield* registry.tools({
          modelID: ModelV2.ID.make(model.api.id),
          providerID: model.providerID,
          agent: ag,
          permission: captureSession.permission,
        }).pipe(
          Effect.catchCause(() => Effect.succeed([] as Tool.Def[])),
        )
        const tools: Record<string, AITool> = {}
        for (const item of registryTools) {
          const schema = ProviderTransform.schema(model, ToolJsonSchema.fromTool(item))
          tools[item.id] = tool({
            description: item.description,
            inputSchema: jsonSchema(schema),
          })
        }
        // Convert agent permission from PermissionV1.Ruleset { permission, pattern, action }
        // to V2 shape { action, resource, effect } expected by fork consumer mapping
        // (prompt.ts:1762-1766). Pattern: core/src/permission/index.ts:160-161.
        const parentPermission = (ag.permission ?? []).map((rule) => ({
          action: rule.permission,
          resource: rule.pattern,
          effect: rule.action,
        }))
        return { system, tools, inheritedMessages, parentPermission }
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
            .setTitleIfDefault({
              sessionID: input.session.id,
              title: stable,
              expectedRevision: input.session.titleRevision ?? 0,
              source: "generated",
            })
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
      const agModel = yield* agentModel(ag)
      const sessionModel = agModel
        ? undefined
        : yield* provider.getModel(input.providerID, input.modelID).pipe(
            Effect.catch(() => Effect.succeed(undefined)),
          )
      if (!agModel && !sessionModel) {
        yield* Effect.logError(
          "session's selected model unavailable for title generation; skipping (pick a different model to retry)",
          { providerID: input.providerID, modelID: input.modelID },
        )
        return
      }
      const mdl = agModel
        ? yield* provider.getModel(agModel.providerID, agModel.modelID)
        : sessionModel!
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
          retries: 2,
          messages: [{ role: "user", content: "Generate a title for this conversation:\n" }, ...msgs],
        })
        .pipe(
          Stream.filter(LLMEvent.is.textDelta),
          Stream.map((e) => e.text),
          Stream.mkString,
          Effect.orDie,
        )
      const cleaned = cleanSessionTitle(text)
      if (!cleaned) return
      const t = cleaned.length > 100 ? cleaned.substring(0, 97) + "..." : cleaned
      yield* sessions
        .setTitleIfDefault({
          sessionID: input.session.id,
          title: t,
          expectedRevision: input.session.titleRevision ?? 0,
          source: "generated",
        })
        .pipe(Effect.catchCause((cause) => Effect.logError("failed to generate title", { error: Cause.squash(cause) })))
    })

    const handleSubtask = Effect.fn("SessionPrompt.handleSubtask")(function* (input: {
      task: SessionV1.SubtaskPart
      model: Provider.Model
      lastUser: SessionV1.User
      sessionID: SessionID
      session: Session.Info
      msgs: SessionV1.WithParts[]
    }) {
      const { task, model, lastUser, sessionID, session, msgs } = input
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
          extra: { bypassAgentCheck: true, promptOps, model: taskModel },
          messages: msgs,
          metadata: (val: { title?: string; metadata?: Record<string, any> }) =>
            Effect.gen(function* () {
              part = yield* sessions.updatePart({
                ...part,
                type: "tool",
                state: { ...part.state, ...val },
              } satisfies SessionV1.ToolPart)
            }),
          ask: (req: any) =>
            permission
              .ask({
                ...req,
                sessionID,
                ruleset: Agent.runtimePermission(taskAgent, session.permission),
              })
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
                extendEnv: true,
                env: { ...shellEnv.env, TERM: "dumb" },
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
        const hint = err.suggestions?.length ? ` Did you mean: ${err.suggestions.join(", ")}?` : ""
        yield* events.publish(Session.Event.Error, {
          sessionID,
          error: new NamedError.Unknown({
            message: `Model not found: ${err.providerID}/${err.modelID}.${hint}`,
          }).toObject(),
        })
      }
      return yield* Effect.die(err)
    })

    const currentModel = Effect.fnUntraced(function* (sessionID: SessionID) {
      const current = yield* db
        .select({ model: SessionTable.model })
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
      const model = input.model ?? resolvedAgentModel ?? (yield* currentModel(input.sessionID))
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
      const variant = input.variant ?? (ag.variant && full?.variants?.[ag.variant] ? ag.variant : undefined)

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
              if (!content) throw new Error(`Resource not found: ${clientName}/${uri}`)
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

    const lastAssistant = Effect.fnUntraced(function* (sessionID: SessionID) {
      const match = yield* sessions.findMessage(sessionID, (m) => m.info.role !== "user").pipe(Effect.orDie)
      if (Option.isSome(match)) return match.value
      const msgs = yield* sessions.messages({ sessionID, limit: 1 }).pipe(Effect.orDie)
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
        const subagentWaitStartedAt = Date.now()
        let subagentWaitInjected = false
        let uncommittedHintInjected = false
        let textLoopRecoveryAttempts = 0
        let step = 0
        let textToolCallRetries = 0
        // F4: at most one degenerate-end retry per user turn (each runLoop is one turn).
        let degenerateRetries = 0
        // C4b: the degenerate retry below applies only to a step this loop call produced. A turn
        // that finished before runLoop was entered (an idle session woken by an inbox/supervisor
        // message) exits as before instead of starting a paid LLM retry on every wake.
        let entryAssistantID: string | undefined
        let entryAssistantCaptured = false
        const dropReplay = new Map<string, DegenerateKind>()
        let skipOverflowCheck = false
        const compactionGuard = CompactionGuard.make()
        const session = yield* sessions.get(sessionID).pipe(Effect.orDie)

        // Task stop-condition gate (root session, main agent only): before honoring a stop, nudge
        // once per non-terminal task board with a synthetic user turn; after
        // MAX_TASK_GATE_MAIN_REACT nudges warn and allow the stop.
        // Mirrors core/src/session/prompt.ts:1822-1870 (TaskGate.decide :1834).
        const taskGate = Effect.fn("SessionPrompt.taskGate")(function* (lastUser: SessionV1.User) {
          if ((agentID ?? "main") !== "main" || session.parentID) return false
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
          if (!decision.needReentry) {
            if (decision.capExceeded)
              yield* Effect.logWarning("task gate hit cap; allowing stop", {
                "session.id": sessionID,
                incompleteTasks: decision.incompleteTasks,
              })
            yield* taskGateState.clear(sessionID)
            return false
          }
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
          // XH slice 2: peer rows use the same synthetic-user path. The ref keeps
          // PeerMessage out of runLoop's Effect type; the poller wakes idle sessions.
          const peer = peerDrainRef.current
          if (peer) yield* peer.drain(sessionID, agentID ?? "main").pipe(Effect.ignore)

          let msgs = yield* MessageV2.filterCompactedEffect(sessionID).pipe(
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
          // No default cap (owner, 2026-11-07): the fallback is Infinity, matching upstream opencode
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
          if (yield* contract.envelope()) break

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
          // Some providers return "stop" even when the assistant message contains
          // tool calls. Keep the loop running so tool results can be sent back to
          // the model, but ignore cleanup-marked interrupted orphans.
          const hasToolCalls =
            lastAssistantMsg?.parts.some(
              (part) => part.type === "tool" && !part.metadata?.providerExecuted && !isOrphanedInterruptedTool(part),
            ) ?? false

          if (
            lastAssistant?.finish &&
            !["tool-calls", "unknown"].includes(lastAssistant.finish) &&
            !hasToolCalls &&
            lastAssistant.parentID === lastUser.id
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
              lastAssistant.finish === "stop" &&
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
            const degenerate = degenerateStep({
              finish: lastAssistant.finish,
              error: lastAssistant.error,
              parts: lastAssistantMsg?.parts ?? [],
            })
            const invalidOutputPolicy = resolveInvalidOutputPolicy({
              agentName: lastUser.agent,
              agentID: lastUser.agentID,
            })
            if (degenerate && !dsmlToolCallStop && degenerateRetries === 0 && lastAssistantMsg && producedThisLoop) {
              degenerateRetries++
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
                      : degenerate.kind === "fragment"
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
                      : "Your previous response contained no usable answer (it had only reasoning, or was empty).",
                  degenerate.kind === "fragment"
                    ? "Re-issue it through the real tool channel; do not paste markup as text."
                    : degenerate.kind === "repetition"
                      ? "Continue the task from where it stopped; do not repeat the same reasoning."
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
              degenerateRetries > 0 &&
              (degenerate.kind === "empty" || degenerate.kind === "think-only") &&
              lastAssistantMsg
            ) {
              const error = new NamedError.Unknown({
                message: "Model returned no usable answer (reasoning only or empty) after one retry.",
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
                  (part) => part.type === "tool" && !part.metadata?.providerExecuted,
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
                text: OUTPUT_LENGTH_REMINDER,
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
            // Goal stop-condition gate (only for main agent, not subagents).
            // Goal.runGate treats agentID "main" (its default) as the top-level
            // thread and skips gating for anything else -- session.parentID is
            // this codebase's actual top-level-vs-subagent signal (see the
            // !session.parentID check above), not the agent *persona* name
            // (e.g. "build"), which is never literally "main" and made this
            // gate a permanent no-op.
            if (lastUser) {
              // Narrowed casts: opencode MessageV2 (SessionV1 shapes, optional retryCount) vs core MessageV2 (required retryCount) + dual-path Session tag
              const shouldReenter = yield* Goal.runGate({
                sessionID,
                // opencode/src/session/prompt.ts:1399 (opencode MessageV2) vs core/src/session/goal.ts (core MessageV2)
                lastUser: lastUser as unknown as Parameters<typeof Goal.runGate>[0]["lastUser"],
                // opencode/src/session/prompt.ts:1400 (opencode MessageV2[]) vs core/src/session/goal.ts (core MessageV2[])
                msgs: msgs as unknown as Parameters<typeof Goal.runGate>[0]["msgs"],
                agentID: session.parentID ? lastUser.agent : undefined,
              }).pipe(
                Effect.provideService(Goal.Service, goal),
                Effect.provideService(Bus.Service, bus),
                // opencode/src/session/prompt.ts:1405 (opencode Session.Interface) vs core/src/session/goal.ts (CoreSessionInterface)
                Effect.provideService(CoreSessionService, sessions as unknown as CoreSessionInterface),
              )
              if (shouldReenter) continue
            }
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
            // FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4809-4912 (waitForSubagents reminder)
            if ((agentID ?? "main") === "main" && !session.parentID) {
              const active = (yield* supervisorRegistry.listBySession(sessionID)).filter(
                (sup) =>
                  (sup.mode === "subagent" || sup.background) &&
                  (sup.status === "pending" || sup.status === "running"),
              )
              const activeIds = active.map((sup) => sup.supervisorID)
              const waitAction = subagentWaitAction({
                mainAgent: true,
                activeIds,
                startedAt: subagentWaitStartedAt,
                now: Date.now(),
                alreadyInjected: subagentWaitInjected,
              })
              if (waitAction === "inject" && lastUser) {
                subagentWaitInjected = true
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
                  text: subagentWaitReminder(activeIds),
                })
                continue
              }
            }
            // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1128 ("exiting loop" before `break`)
            if (lastUser && (yield* contract.stop(lastUser))) continue

            // Auto-dream/distill at the end of a root session. The trigger is
            // per exact directory and requires N completed sessions since the
            // last run; the prompt carries the code-generated scope. Skip the
            // auto sessions themselves: they are roots too, and interval 0
            // would otherwise spawn an unbounded chain.
            if (
              !session.parentID &&
              session.title !== AUTO_DREAM_TITLE &&
              session.title !== AUTO_DISTILL_TITLE
            ) {
              const cfg = yield* config.get()
              const dreamTrigger = yield* shouldAutoDream(cfg, { directory: ctx.directory }).pipe(
                Effect.catch(() => Effect.succeed(false)),
              )
              const distillTrigger = yield* shouldAutoDistill(cfg, { directory: ctx.directory }).pipe(
                Effect.catch(() => Effect.succeed(false)),
              )
              if (dreamTrigger || distillTrigger) {
                const dreamScope = dreamTrigger
                  ? yield* buildDreamScope({ directory: ctx.directory, projectID: ctx.project.id, windowDays: 7 })
                  : undefined
                const distillScope = distillTrigger
                  ? yield* buildDreamScope({ directory: ctx.directory, projectID: ctx.project.id, windowDays: 30 })
                  : undefined
                const dreamMemoryFile = memoryPath((dreamScope ?? distillScope)!.projectKey)
                const mdl = { providerID: lastUser.model.providerID, modelID: lastUser.model.modelID }
                if (dreamTrigger) {
                  yield* Effect.gen(function* () {
                    const s = yield* sessions.create({ title: AUTO_DREAM_TITLE })
                    yield* prompt({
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
                  }).pipe(
                    Effect.catch((err: unknown) => Effect.logError("auto-dream prompt failed", { error: String(err) })),
                    Effect.forkIn(scope),
                  )
                }
                if (distillTrigger) {
                  yield* Effect.gen(function* () {
                    const s = yield* sessions.create({ title: AUTO_DISTILL_TITLE })
                    yield* prompt({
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
                  }).pipe(
                    Effect.catch((err: unknown) => Effect.logError("auto-distill prompt failed", { error: String(err) })),
                    Effect.forkIn(scope),
                  )
                }
              }
            }

            yield* Effect.logInfo("exiting loop", { "session.id": sessionID })
            yield* Effect.logInfo("rl:exit", { "session.id": sessionID, step, site: "finish-gate" })
            break
          }

          step++
          // Per-step turn heartbeat: only writer of turn_count; advances last_turn_time/time_updated so the orchestrator can tell progressing children from stalled ones. Safe 0-row no-op when no registry row exists.
          yield* supervisorRegistry.updateTurn(sessionID, agentID ?? "main").pipe(Effect.ignore)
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
                  }),
                ),
                Effect.forkIn(scope),
              )
            }
          }

          const model = yield* getModel(lastUser.model.providerID, lastUser.model.modelID, sessionID)
          const task = tasks.pop()

          if (task?.type === "subtask") {
            yield* handleSubtask({ task, model, lastUser, sessionID, session, msgs })
            continue
          }

          if (task?.type === "compaction") {
            const attempts = CompactionGuard.advance(compactionGuard, msgs, lastUser.id)
            if (attempts > CompactionGuard.MAX_CONSECUTIVE) {
              yield* bus.publish(CompactionGuard.Failed, { sessionID, reason: "limit", attempts: attempts - 1 })
              yield* Effect.logWarning("rl:exit", { "session.id": sessionID, step, site: "compaction:limit" })
              break
            }
            const result = yield* compaction.process({
              messages: msgs,
              parentID: lastUser.id,
              sessionID,
              auto: task.auto,
              overflow: task.overflow,
            })
            if (result === "stop") {
              const failed = CompactionGuard.failure(
                yield* MessageV2.filterCompactedEffect(sessionID).pipe(Effect.provideService(Database.Service, database)),
              )
              if (failed) yield* bus.publish(CompactionGuard.Failed, { sessionID, reason: "error", attempts, ...failed })
              yield* Effect.logInfo("rl:exit", { "session.id": sessionID, step, site: "compaction:stop" })
              break
            }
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

          if (!skipOverflowCheck && !usageRecovered && !isBoundedComputation && lastFinished && lastFinished.tokens) {
            const fireOps = yield* ops()
            yield* prune
              .fireCheckpoints({
                sessionID,
                // opencode/src/session/prompt.ts:1533 (Provider.Model V2) vs core/src/session/processor.ts (Provider.Model V1)
                model: model as unknown as Parameters<typeof prune.fireCheckpoints>[0]["model"],
                tokens: lastFinished.tokens,
                promptOps: fireOps,
                agentID: lastUser.agentID,
              })
              .pipe(Effect.ignore)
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
          msgs = yield* SessionReminders.apply({
            messages: msgs,
            agent,
            session,
            memoryPaths: yield* supervisorRegistry.servesCheckpoint(sessionID, effectiveAgentID),
            skills: yield* skill.available(agent),
            plan: Session.plan(session, ctx),
          }).pipe(
            Effect.provideService(RuntimeFlags.Service, flags),
            Effect.provideService(FSUtil.Service, fsys),
            Effect.provideService(Session.Service, sessions),
          )

          // FORK_DELTA: port of core/src/session/prompt.ts:2177-2205 (active recall
          // reminder) after the user turn. In-memory only: msgs is re-read each step.
          if (yield* checkpoint.hasMemoryOrTasks(sessionID).pipe(Effect.catch(() => Effect.succeed(false)))) {
            const target = msgs.findLast((m) => m.info.role === "user")
            const sessMemDir = metaDir(sessionID)
            target?.parts.push({
              id: PartID.ascending(),
              messageID: target.info.id,
              sessionID: target.info.sessionID,
              type: "text",
              synthetic: true,
              text: [
                "<system-reminder>",
                `This session has memory at ${sessMemDir}/. Recall content`,
                "not in your context with:",
                `- memory({ operation: "search", query: "<keyword>" })`,
                `- task({ operation: "list" })`,
                `- supervisor({ operation: "status", supervisor_id: "<id>" })`,
                `- Read(file_path="${sessMemDir}/...")`,
                "",
                "Don't ask the user about something memory may already record.",
                "</system-reminder>",
              ].join("\n"),
            })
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
          })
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
                text: AdvisorRun.renderDisplay(advice.notes, advice.reasons, advice.failed),
                synthetic: true,
                ignored: true,
                time: { start: now, end: now },
                metadata: {
                  advisor: {
                    invoked: true,
                    notes: advice.notes,
                    reasons: advice.reasons,
                    failed: advice.failed,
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
          const loopGuard = LoopGuard.loopGuardFromMessages(msgs)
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

          // FORK_DELTA: MiMo v0.1.18 session/prompt.ts:5741-5825 + session/prompt/loop-streak.ts.
          // Request-layer recovery: re-apply every persisted span before the next request so the
          // view is stable, then detect a new trailing streak, persist ONE synthetic span part on
          // the parent user, and omit the streak assistants from this and later requests. With the
          // switch off, keep the reminder-only behavior.
          const streakCfg = (yield* config.get()).experimental?.loop_streak_recovery
          if (streakCfg?.enabled) {
            const reapplied = applyAllPersistedCrops(msgs, true)
            if (reapplied.omitted.length > 0) msgs = reapplied.kept as typeof msgs
            // A new streak is still detectable on the cropped view (the model can loop again).
            if (lastFinished && lastUser.id < lastFinished.id) {
              const triggerCount = streakCfg.trigger_count ?? LOOP_STREAK_TRIGGER_COUNT
              const maxSpan = streakCfg.max_span ?? LOOP_STREAK_MAX_SPAN
              const entries = msgs.flatMap((message) => {
                if (message.info.role !== "assistant" || !message.info.finish) return []
                const key = streakKey(message.parts)
                if (!key) return []
                return [{ id: message.info.id, key }]
              })
              const span = detectStreak(entries, triggerCount, maxSpan)
              // detectStreak.toId is the last keyed finished assistant; an empty-key tail
              // means the streak already broke, so leave the historical span to re-apply.
              if (span && span.toId === lastFinished.id) {
                const crop = cropMessagesForStreak(msgs, span)
                if (crop.omitted.length > 0) {
                  msgs = crop.kept as typeof msgs
                  const parentMsg =
                    msgs.findLast((message) => message.info.id === lastUser.id) ??
                    msgs.findLast((message) => message.info.role === "user")
                  if (parentMsg) {
                    const spanPart = yield* sessions.updatePart({
                      id: PartID.ascending(),
                      messageID: parentMsg.info.id,
                      sessionID: parentMsg.info.sessionID,
                      type: "text" as const,
                      synthetic: true,
                      ignored: true,
                      text: "",
                      metadata: cropMetadata(span),
                    })
                    parentMsg.parts.push(spanPart)
                  }
                }
              }
            }
          } else {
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
                !target.parts.some(
                  (part) => part.type === "text" && part.text?.includes("steps have been identical"),
                )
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
          }

          const finalizeInterruptedAssistant = Effect.gen(function* () {
            if (msg.time.completed) return
            msg.error ??= MessageV2.fromError(new DOMException("Aborted", "AbortError"), {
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
            )

            // FORK_DELTA: persist the sticky MCP deferral once per deferral so a
            // fresh process rebuilds it from the transcript, not the local Set.
            // MiMo v0.1.16 session/prompt.ts:1481-1502, :2305-2313.
            const markerTarget = msgs.findLast(
              (m) => m.info.role === "user" && m.parts.some((p) => p.type !== "text" || !p.ignored),
            )
            if (wasMcpDeferred(tools) && markerTarget && !hasMcpDeferralMarker(msgs)) {
              const part = yield* sessions.updatePart({
                id: PartID.ascending(),
                messageID: markerTarget.info.id,
                sessionID: markerTarget.info.sessionID,
                type: "text" as const,
                synthetic: true,
                text: "MCP tools are deferred for this session; use mcp_tool_search to load a tool schema before calling one.",
                metadata: { mcpDeferredTools: true },
              })
              markerTarget.parts.push(part)
            }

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

            yield* plugin.trigger("experimental.chat.messages.transform", {}, { messages: msgs })

            // Harness mode injection: detect harness agent and inject prompt
            const cfg = yield* config.get()
            const maxModeCfg = cfg.experimental?.maxMode
            yield* applyHarnessInjection(msgs as never, agent as never, cfg as never, ctx)

            // Bounded context for supervisor turns: a subagent/peer that is not
            // contextMode "full" only sees its own messages, not the full
            // growing parent session. Full-context supervisors keep the
            // undifferentiated full-session behavior until the real ForkContext
            // snapshot mechanism not yet implemented.
            const supervisorRecord = lastUser.agentID
              ? yield* supervisorRegistry.get(sessionID, lastUser.agentID).pipe(Effect.orElseSucceed(() => undefined))
              : undefined
            const boundedMsgs =
              lastUser.agentID && supervisorRecord?.contextMode !== "full"
                ? msgs.filter((m) => m.info.agentID === lastUser.agentID)
                : msgs

            // Fork-agent turn: full-context subagents/peers drive their turn
            // from the parent's ForkContext snapshot (captured at spawn by
            // Supervisor.getForkContext, see packages/supervisor/src/spawn.ts), not from
            // the undifferentiated growing parent session. Ported from the V2
            // runLoop (packages/core/src/session/prompt.ts) so the frozen
            // parent context not yet passed to child turns.
            const isForkAgent =
              supervisorRecord?.contextMode === "full" &&
              (supervisorRecord.mode === "subagent" || supervisorRecord.mode === "peer")
            if (isForkAgent) {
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
                      system: forkCtx.system,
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
                      system: forkCtx.system,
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
                yield* Effect.logWarning("max mode: text repetition detected, terminating", { sessionID }).pipe(Effect.ignore)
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
                const attempt2: RebuildAttempt = yield* attemptRebuild({
                  sessionID,
                  msgs,
                  agentID: lastUser.agentID,
                  agent: lastUser.agent,
                  model: { providerID: model.providerID, id: model.id },
                  writerWaitMs: AUTO_WRITER_WAIT_MS,
                  contextTokens: lastFinished?.tokens
                    ? overflowContextTokens(lastFinished.tokens)
                    : Number.POSITIVE_INFINITY,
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
            const [skills, env, instructions, mcpInstructions, modelMsgs] = yield* Effect.all([
              sys.skills(agent),
              sys.environment(model),
              instruction.system().pipe(Effect.orDie),
              sys.mcp(agent, session.permission),
              // F4: retry history drops the degenerate step's reasoning and payload text.
              MessageV2.toModelMessagesEffect(replayable(boundedMsgs), model),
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
            const system = [
              ...env,
              ...instructions,
              ...(mcpInstructions ? [mcpInstructions] : []),
              ...(skills ? [skills] : []),
            ]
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
              system.push(block)
            }
            // opencode/src/session/prompt.ts:1911 (opencode MessageV2.format) vs MaxMode.runMaxStep signature
            const format: { type: string } = lastUser.format ?? { type: "text" as const }
            if (format.type === "json_schema") system.push(STRUCTURED_OUTPUT_SYSTEM_PROMPT)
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
                    system,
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
                    system,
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
              yield* Effect.logWarning("max mode: text repetition detected, terminating", { sessionID }).pipe(Effect.ignore)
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
              const attempt2: RebuildAttempt = yield* attemptRebuild({
                sessionID,
                msgs,
                agentID: lastUser.agentID,
                agent: lastUser.agent,
                model: { providerID: model.providerID, id: model.id },
                writerWaitMs: AUTO_WRITER_WAIT_MS,
                contextTokens: lastFinished?.tokens
                  ? overflowContextTokens(lastFinished.tokens)
                  : Number.POSITIVE_INFINITY,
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
            // Goal stop-condition gate (second site: after outcome break).
            // See the first call site above for why agentID must be
            // session.parentID-derived, not the agent persona name.
            if (lastUser) {
              // Narrowed casts: same dual-path + format mismatch as first site (see comment above)
              const shouldReenter = yield* Goal.runGate({
                sessionID,
                // opencode/src/session/prompt.ts:2082 (opencode MessageV2) vs core/src/session/goal.ts (core MessageV2)
                lastUser: lastUser as unknown as Parameters<typeof Goal.runGate>[0]["lastUser"],
                // opencode/src/session/prompt.ts:2083 (opencode MessageV2[]) vs core/src/session/goal.ts (core MessageV2[])
                msgs: msgs as unknown as Parameters<typeof Goal.runGate>[0]["msgs"],
                agentID: session.parentID ? lastUser.agent : undefined,
              }).pipe(
                Effect.provideService(Goal.Service, goal),
                Effect.provideService(Bus.Service, bus),
                // opencode/src/session/prompt.ts:2088 (opencode Session.Interface) vs core/src/session/goal.ts (CoreSessionInterface)
                Effect.provideService(CoreSessionService, sessions as unknown as CoreSessionInterface),
              )
              if (shouldReenter) continue
            }
            // FORK_DELTA: opencode v1.19.5 packages/opencode/src/session/prompt.ts:1334 (`if (outcome === "break") break`)
            if (lastUser && (yield* contract.stop(lastUser))) continue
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

        yield* compaction.prune({ sessionID }).pipe(Effect.ignore, Effect.forkIn(scope))
        yield* Effect.logInfo("rl:return", { "session.id": sessionID, step })
        return yield* lastAssistant(sessionID)
      },
    )

    const loop: (input: LoopInput) => Effect.Effect<SessionV1.WithParts> = Effect.fn("SessionPrompt.loop")(function* (
      input: LoopInput,
    ) {
      const run = runLoop(input.sessionID, input.agentID, input.task_id, input.steps, input.token_cap, input.wall_time_ms, input.source)
      return yield* state.ensureRunning(
        input.sessionID,
        input.agentID ?? "main",
        lastAssistant(input.sessionID),
        run,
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
      const templateCommand = yield* Effect.promise(async () => cmd.template)

      const placeholders = templateCommand.match(placeholderRegex) ?? []
      let last = 0
      for (const item of placeholders) {
        const value = Number(item.slice(1))
        if (value > last) last = value
      }

      const withArgs = templateCommand.replaceAll(placeholderRegex, (_, index) => {
        const position = Number(index)
        const argIndex = position - 1
        if (argIndex >= args.length) return ""
        if (position === last) return args.slice(argIndex).join(" ")
        return args[argIndex]
      })
      const usesArgumentsPlaceholder = templateCommand.includes("$ARGUMENTS")
      let template = withArgs.replaceAll("$ARGUMENTS", input.arguments)

      if (placeholders.length === 0 && !usesArgumentsPlaceholder && input.arguments.trim()) {
        template = template + "\n\n" + input.arguments
      }

      const shellMatches = ConfigMarkdown.shell(template)
      if (shellMatches.length > 0) {
        const cfg = yield* config.get()
        // K6: the template text is config content, and a project config is project code.
        // Gate the snippets by the source that supplied this command's template. A denied
        // source leaves the snippets out; the rest of the template still reaches the model.
        const shellSource = Config.commandShellSource(cfg.code_origins, input.command)
        if (!Config.sourceMayRun(shellSource)) {
          if (shellSource !== undefined) TrustGate.warnDenied(shellSource)
          template = template.replace(bashRegex, "")
        } else {
          // K6: a project-selected shell is gated like tool/shell.ts; denied falls back.
          const sh = promptShell(cfg)
          const results = yield* Effect.promise(() =>
            Promise.all(
              shellMatches.map(async ([, cmd]) => (await Process.text([cmd], { shell: sh, nothrow: true })).text),
            ),
          )
          let index = 0
          template = template.replace(bashRegex, () => results[index++])
        }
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
      if (input.command === "dream" || input.command === "distill") {
        const scoped = yield* sessions.get(input.sessionID).pipe(Effect.orDie)
        const scope = yield* buildDreamScope({
          directory: scoped.directory,
          projectID: scoped.projectID,
          windowDays: input.command === "distill" ? 30 : 7,
        })
        templateParts.unshift({
          type: "text",
          text: `${scope.block}\n\nCurrent project memory file (edit exactly this file): ${memoryPath(scope.projectKey)}`,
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

      const result = yield* prompt({
        sessionID: input.sessionID,
        messageID: input.messageID,
        model: userModel,
        agent: userAgent,
        parts,
        variant: input.variant,
      })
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
      loop,
      shell,
      command,
      resolvePromptParts,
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

const GoalNode = LayerNode.make({
  service: Goal.Service,
  layer: Goal.defaultLayer as Layer.Layer<Goal.Service>,
  deps: [Provider.node],
})

const BusNode = LayerNode.make({
  service: Bus.Service,
  layer: Bus.layer,
  deps: [],
})

const SupervisorRegistryNode = LayerNode.make({
  service: SupervisorRegistryService.Service,
  layer: SupervisorRegistryService.defaultLayer,
  deps: [],
})

const TaskRegistryNode = LayerNode.make({
  service: TaskRegistry.Service,
  layer: TaskRegistry.layer as Layer.Layer<TaskRegistry.Service>,
  deps: [Database.node, BusNode, Config.node],
})

const TaskGateStateNode = LayerNode.make({
  service: TaskGateState.Service,
  layer: TaskGateState.defaultLayer,
  deps: [],
})

const MemoryNode = LayerNode.make({
  service: Memory.Service,
  layer: Memory.layer as Layer.Layer<Memory.Service>,
  deps: [Database.node, Config.node, EmbeddingNode, VectorStoreNode],
})

const SessionCheckpointNode = LayerNode.make({
  service: SessionCheckpoint.Service,
  layer: SessionCheckpoint.layer as Layer.Layer<SessionCheckpoint.Service>,
  deps: [Session.node, BusNode, EventV2.node, Config.node, MemoryNode, TaskRegistryNode, SupervisorRegistryNode],
})
const SessionPruneNode = LayerNode.make({
  service: SessionPrune.Service,
  layer: SessionPrune.layer as Layer.Layer<SessionPrune.Service>,
  deps: [Session.node, Config.node, SessionCheckpointNode, SupervisorRegistryNode],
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
