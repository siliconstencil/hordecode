import { Effect, Exit, Schema, Deferred, Option } from "effect"
import * as Tool from "./tool"
// FORK_DELTA: MiMo 0.1.12 packages/opencode/src/tool/actor.txt:5-33 (spawn default), limited
// to status/wait semantics this customized supervisor implements.
import DESCRIPTION from "./supervisor.txt"
import { withDelegationWording } from "../session/delegation-wording"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { SupervisorWaiter } from "@opencode-ai/supervisor/waiter"
import { spawnRef } from "@opencode-ai/supervisor/spawn-ref"
import { handedOffOnTimeout } from "@opencode-ai/supervisor/spawn"
import type { Interface as SupervisorInterface, AgentOutcome, ForkContext } from "@opencode-ai/supervisor/spawn"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { Inbox } from "@opencode-ai/inbox"
import type { Supervisor } from "@opencode-ai/supervisor/schema"
import { Agent } from "@/agent/agent"
import { Session } from "@/session/session"
import * as ModelValue from "@/session/model-value"
import { SessionID as SessionIDSchema } from "../session/schema"
import type { SessionID } from "../session/schema"
import { Provider, sortVisionModels } from "@/provider/provider"
import { toLegacyProviderID, toLegacyModelID } from "@opencode-ai/core/provider/bridge"
import { prefixCaptureRef } from "@opencode-ai/core/session/prefix-capture-ref"
import { estimateForkTokens, forkTaskPrompt, selectForkSlice, trimTrailingToolCall } from "./fork-context"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { Database } from "@opencode-ai/core/database/database"
import type { SupervisorPromptOps } from "@opencode-ai/core/session/prompt"
import { Config } from "@/config/config"
import * as Budget from "@/session/budget"
import { findTaskInParents } from "./task"
import { supervisorResultStatusAttr, waitStatus } from "./supervisor-result"
import {
  MAX_SUBAGENT_DEPTH,
  acquireSubagentSlot,
  rootSessionOf,
  subagentBreadthRefusal,
  subagentDepthLimit,
  subagentDepthOf,
  subagentDepthRefusal,
  maxSubagentsLimit,
} from "./subagent-limits"

// The depth and breadth limits live in subagent-limits.ts; re-exported for existing importers.
export {
  DEFAULT_MAX_SUBAGENTS,
  DEFAULT_SUBAGENT_DEPTH,
  MAX_SUBAGENT_DEPTH,
  MAX_SUBAGENTS,
  maxSubagentsLimit,
  runningSubagents,
  subagentDepthLimit,
} from "./subagent-limits"

const ResumeIdDescription =
  "(optional) Existing subagent supervisor_id to resume. The new prompt runs as a new turn in that subagent's own session, so it keeps its prior messages and tool outputs. Errors if the id is unknown, still running, or a peer (use send). Omit to start a new supervisor."

const resumeNote = (supervisorID: string, sessionID: string) =>
  `Resumed supervisor ${supervisorID} in its existing session ${sessionID}; prior messages are kept and no new supervisor id was allocated.`

const SupervisorIdDescription =
  "Supervisor session id to operate on. Distinct from the user-task IDs (T1, T2, ...) used by the `task` tool."
const TimeoutDescription =
  "(optional) Milliseconds to wait before returning { status: 'timeout' }. Default 600000 (10 min)."
const SubagentTypeDescription =
  'Agent type to spawn; one of the agent types listed in the tool description. Optional, defaults to "general".'

const RunOperation = Schema.Struct({
  action: Schema.Literal("run").pipe(
    Schema.annotate({
      description:
        "Spawn a subagent and block until it completes; the result is returned inline as the tool response.",
    }),
  ),
  description: Schema.String,
  prompt: Schema.String,
  subagent_type: Schema.optional(Schema.String.pipe(Schema.annotate({ description: SubagentTypeDescription }))),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  supervisor_id: Schema.optional(Schema.NullOr(Schema.String.pipe(Schema.annotate({ description: ResumeIdDescription })))),
  timeout_ms: Schema.optional(Schema.NullOr(Schema.Number)),
  context: Schema.optional(Schema.NullOr(Schema.Literals(["none", "state", "fork"]))),
  task_id: Schema.optional(Schema.NullOr(Schema.String)),
  output_schema: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
})

const SpawnOperation = Schema.Struct({
  action: Schema.Literal("spawn").pipe(
    Schema.annotate({
      description:
        "Spawn a subagent and return its supervisor_id immediately; result is delivered as a notification or via a separate `wait` call.",
    }),
  ),
  description: Schema.String,
  prompt: Schema.String,
  subagent_type: Schema.optional(Schema.String.pipe(Schema.annotate({ description: SubagentTypeDescription }))),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  supervisor_id: Schema.optional(Schema.NullOr(Schema.String.pipe(Schema.annotate({ description: ResumeIdDescription })))),
  context: Schema.optional(Schema.NullOr(Schema.Literals(["none", "state", "fork"]))),
  task_id: Schema.optional(Schema.NullOr(Schema.String)),
  output_schema: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
})

const StatusOperation = Schema.Struct({
  action: Schema.Literal("status"),
  supervisor_id: Schema.optional(Schema.NullOr(Schema.String.pipe(Schema.annotate({ description: SupervisorIdDescription })))),
})

const WaitOperation = Schema.Struct({
  action: Schema.Literal("wait"),
  supervisor_id: Schema.optional(Schema.NullOr(Schema.String.pipe(Schema.annotate({ description: SupervisorIdDescription })))),
  timeout_ms: Schema.optional(Schema.NullOr(Schema.Number)).pipe(Schema.annotate({ description: TimeoutDescription })),
})

const CancelOperation = Schema.Struct({
  action: Schema.Literal("cancel"),
  supervisor_id: Schema.optional(Schema.NullOr(Schema.String.pipe(Schema.annotate({ description: SupervisorIdDescription })))),
})

const SendOperation = Schema.Struct({
  action: Schema.Literal("send"),
  to_session_id: Schema.optional(Schema.NullOr(Schema.String)),
  to_supervisor_id: Schema.optional(Schema.NullOr(Schema.String.pipe(
    Schema.annotate({
      description: "Target supervisor ID. Use 'main' to send to a session's main agent, or a subagent ID like 'explore-1'.",
    }),
  ))),
  content: Schema.String.pipe(
    Schema.annotate({ description: "Message content (plain text). Wrapped in <inbox> for the receiver." }),
  ),
  type: Schema.optional(Schema.NullOr(Schema.String)),
})

const ModelsOperation = Schema.Struct({
  action: Schema.Literal("models"),
  vision: Schema.optional(Schema.NullOr(Schema.Boolean)),
  limit: Schema.optional(Schema.NullOr(Schema.Number)),
})

const Operation = Schema.Union([
  RunOperation,
  SpawnOperation,
  StatusOperation,
  WaitOperation,
  CancelOperation,
  SendOperation,
  ModelsOperation,
] as const)

export const Parameters = Schema.Struct({
  operation: Operation,
})

export function formatSupervisorValidationError(error: unknown) {
  const text = String(error)
  const rawPath = text.match(/at (\[[^\]]+\](?:\[[^\]]+\])*)/)?.[1]
  const field = rawPath ? rawPath.replace(/\["([^"]+)"\]/g, ".$1").replace(/^\./, "") : "operation"
  const problem = text.includes("Missing key") ? "missing" : /Expected number/.test(text) ? "must be a number" : "invalid value"
  return `Fix "${field}" (${problem}); example: {"operation":{"action":"run","description":"Inspect the failing test","prompt":"Read test/x and report the failing assertion.","subagent_type":"general"}}`
}

type Metadata = {
  [key: string]: any
}

interface Op {
  action: string
  subagent_type?: string
  description?: string
  prompt?: string
  model?: string
  supervisor_id?: string
  supervisorID?: string
  timeout_ms?: number
  context?: "none" | "state" | "fork"
  task_id?: string
  output_schema?: Record<string, unknown>
  to_session_id?: string
  to_supervisor_id?: string
  toSupervisorID?: string
  content?: string
  type?: string
  vision?: boolean
  limit?: number
}

function requireSupervisor(): Effect.Effect<SupervisorInterface, never> {
  const a = spawnRef.current
  if (!a) {
    return Effect.die(
      new Error(
        "Supervisor service unavailable -- Supervisor.defaultLayer must be running for the supervisor tool to spawn or cancel supervisors",
      ),
    )
  }
  return Effect.succeed(a)
}

class MissingSupervisorIDError extends Schema.TaggedErrorClass<MissingSupervisorIDError>()("MissingSupervisorIDError", {
  message: Schema.String,
}) {}

const id = "supervisor" as const
const legacyId = "supervisor" as const


export const SupervisorTool = Tool.define(
  id,
  Effect.gen(function* () {
    const supervisorReg = yield* SupervisorRegistryService.Service
    const waiter = yield* SupervisorWaiter.Service
    const agent = yield* Agent.Service
    const tasks = yield* TaskRegistry.Service
    const inboxSvc = yield* Inbox.Service
    const sessions = yield* Session.Service
    const provider = yield* Provider.Service
    const checkpoint = yield* SessionCheckpoint.Service
    const config = yield* Config.Service
    // The tool registry layer always installs Database; serviceOption keeps the
    // tool buildable in unit-test layers that mock only the supervisor services.
    const database = yield* Effect.serviceOption(Database.Service)

    return {
      description: withDelegationWording(DESCRIPTION),
      parameters: Parameters,
      formatValidationError: formatSupervisorValidationError,
      execute: (input: typeof Parameters.Type, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const op = input.operation as Op

          // Subagent supervisors now run in their own child session, so the
          // session tree below the current session (bounded depth) when the
          // direct lookups miss.
          const searchDescendants: (
            sessionID: SessionID,
            supervisorID: string,
            depth: number,
          ) => Effect.Effect<{ entry: Supervisor; sessionID: SessionID } | undefined> = Effect.fn(
            "SupervisorTool.searchDescendants",
          )(function* (sessionID: SessionID, supervisorID: string, depth: number) {
            if (depth >= 8) return undefined
            const kids = yield* sessions.children(sessionID)
            const results = yield* Effect.forEach(kids, (kid) =>
              Effect.gen(function* () {
                const sid = SessionIDSchema.make(kid.id)
                const hit = yield* supervisorReg.get(sid, supervisorID)
                if (hit) return { entry: hit, sessionID: sid }
                return yield* searchDescendants(sid, supervisorID, depth + 1)
              }),
            )
            return results.find((result) => result !== undefined)
          })

          const findSupervisor = Effect.fn("SupervisorTool.findSupervisor")(function* (supervisorID: string) {
            if (!supervisorID || typeof supervisorID !== "string" || supervisorID.length === 0) {
              return yield* new MissingSupervisorIDError({
                message: "supervisor_id is required -- provide supervisor_id or supervisorID",
              })
            }
            const sub = yield* supervisorReg.get(ctx.sessionID, supervisorID)
            if (sub) return { entry: sub, sessionID: ctx.sessionID }
            // Peers use their session id as supervisor id; only attempt that
            // resolution when the id is session-shaped (SessionID is branded
            // "ses..." and make() throws on arbitrary supervisor ids like "explore-1").
            if (supervisorID.startsWith("ses")) {
              const sid = SessionIDSchema.make(supervisorID)
              const peer = yield* supervisorReg.get(sid, supervisorID)
              if (peer) return { entry: peer, sessionID: sid }
            }
            return yield* searchDescendants(ctx.sessionID, supervisorID, 0)
          })

          // Parent session of the calling session when the caller is a subagent (it owns a
          // non-"main" subagent row); undefined for top-level callers.
          const callerSubagentParent = Effect.fn("SupervisorTool.callerSubagentParent")(function* () {
            const rows = yield* supervisorReg.listBySession(ctx.sessionID)
            if (!rows.some((row) => row.supervisorID !== "main" && row.mode === "subagent")) return undefined
            const session = yield* sessions.get(ctx.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
            return session?.parentID ?? undefined
          })

          const unknownResponse = (label: string, supervisorID: string) => ({
            title: `${id} ${label}`,
            metadata: {} as Metadata,
            output: JSON.stringify({ status: "unknown", supervisor_id: supervisorID }),
          })

          if (op.action === "send") {
            // Subagent supervisors run in their own child session; resolve the
            // receiver there so the inbox row lands on the supervisor's session (the
            // inbox layer validates the receiver via the supervisor registry, which
            // is keyed by (sessionID, supervisorID)). Falls back to to_session_id /
            // current session for main-agent sends.
            // back-compat: accept supervisor_id alias, normalize to supervisor_id
            // Fall back to the main-agent's supervisor id ("main") when omitted so
            // the send reaches the main agent's inbox instead of passing undefined
            // into inbox.send (which rejects it as InboxReceiverNotFound).
            const explicitSupervisorID = op.to_supervisor_id ?? op.toSupervisorID
            const toSupervisorID = explicitSupervisorID ?? "main"
            // A subagent's default target is its parent session, not its own "main" row
            // (same parent link spawn.ts notifyTerminal resolves through).
            const subagentParent =
              explicitSupervisorID === undefined ? yield* callerSubagentParent() : undefined
            const found = subagentParent ? { sessionID: subagentParent } : yield* findSupervisor(toSupervisorID)
            const targetSid = found
              ? found.sessionID
              : op.to_session_id !== undefined
                ? SessionIDSchema.make(op.to_session_id)
                : ctx.sessionID
            const sendResult = yield* inboxSvc
              .send({
                receiverSessionID: targetSid,
                receiverSupervisorID: toSupervisorID ?? "main",
                senderSessionID: ctx.sessionID,
                senderSupervisorID: ctx.supervisorID ?? "main",
                content: op.content!,
                ...(op.type !== undefined ? { type: op.type } : {}),
              })
              .pipe(
                Effect.catchTag("InboxReceiverNotFound", () =>
                  Effect.succeed({ inboxID: null, error: "receiver not found" } as const),
                ),
              )
            if ("error" in sendResult) {
              return {
                title: "Send failed",
                metadata: {} as Metadata,
                output: JSON.stringify(sendResult),
              }
            }
            return {
              title: "supervisor send",
              metadata: {} as Metadata,
              output: JSON.stringify(sendResult),
            }
          }

          if (op.action === "status") {
            const supervisorID = op.supervisor_id ?? op.supervisorID
            const found = yield* findSupervisor(supervisorID!)
            if (!found) return unknownResponse("status", supervisorID!)
            const entry = found.entry
            const budget = yield* Budget.treeBudget(sessions, found.sessionID)
            // Cost = this child's own subtree (same as its notification);
            // tree_cost = the whole session-tree ledger the spend limits use.
            const own = yield* Budget.subtreeSpend(sessions, found.sessionID)
            return {
              title: "supervisor status",
              metadata: {} as Metadata,
              output: JSON.stringify({
                // A finished child reads as its terminal outcome, not "idle"
                // (idle only means no turn is executing right now).
                status: entry.status === "idle" && entry.lastOutcome ? entry.lastOutcome : entry.status,
                ...(entry.lastOutcome !== undefined ? { lastOutcome: entry.lastOutcome } : {}),
                supervisor_id: entry.supervisorID,
                description: entry.description,
                agent: entry.agent,
                background: entry.background,
                turnCount: entry.turnCount,
                lastTurnTime: entry.lastTurnTime,
                cost: Number(own.cost.toFixed(4)),
                tree_cost: Number(budget.spend.cost.toFixed(4)),
                ...(entry.lastError !== undefined ? { error: entry.lastError } : {}),
                time: entry.time,
              }),
            }
          }

          if (op.action === "wait") {
            const supervisorID = op.supervisor_id ?? op.supervisorID
            const found = yield* findSupervisor(supervisorID!)
            if (!found) return unknownResponse("wait", supervisorID!)
            const raw = yield* waiter.wait({
              sessionID: found.sessionID,
              supervisor_id: supervisorID!,
              timeout_ms: op.timeout_ms,
            })
            const snap = waitStatus({ ...raw, supervisor_id: raw.supervisor_id })
            const budget = yield* Budget.treeBudget(sessions, found.sessionID)
            const own = yield* Budget.subtreeSpend(sessions, found.sessionID)
            return {
              title: "supervisor wait",
              // The inbox drops the queued notice of a result this call returned (inbox.ts readByWait).
              metadata: { waited: supervisorID } as Metadata,
              output: JSON.stringify({
                ...snap,
                cost: Number(own.cost.toFixed(4)),
                tree_cost: Number(budget.spend.cost.toFixed(4)),
              }),
            }
          }

          if (op.action === "cancel") {
            const supervisorID = op.supervisor_id ?? op.supervisorID
            const found = yield* findSupervisor(supervisorID!)
            if (!found) return unknownResponse("cancel", supervisorID!)
            const entry = found.entry
            // The result states the child's real final state. An idle row carries its
            // outcome; after a cancel the row may already be terminal because the child
            // finished before the cancel landed (spawn.cancel's terminal guard then
            // leaves the row untouched), so re-read it instead of assuming "cancelled".
            const result = (final: Supervisor, cancelled: boolean) => {
              const lastOutcome = final.lastOutcome ?? (cancelled ? "cancelled" : undefined)
              const status =
                final.status === "idle" ? (lastOutcome ?? "idle") : cancelled ? "cancelled" : final.status
              return {
                title: "supervisor cancel",
                metadata: {} as Metadata,
                output: JSON.stringify({
                  status,
                  ...(lastOutcome !== undefined ? { lastOutcome } : {}),
                  supervisor_id: final.supervisorID,
                  description: final.description,
                  agent: final.agent,
                  background: final.background,
                }),
              }
            }

            if (entry.status === "idle") return result(entry, false)

            const supervisorForCancel = yield* requireSupervisor()
            yield* supervisorForCancel.cancel(found.sessionID, entry.supervisorID, "graceful")
            const after = yield* findSupervisor(supervisorID!)
            return result(after?.entry ?? entry, true)
          }

          if (op.action === "models") {
            yield* ctx.ask({
              permission: id,
              patterns: ["models"],
              always: ["*"],
              metadata: { action: op.action },
            })
            const providers = yield* provider.list()
            const allModels = Object.values(providers).flatMap((info) => Object.values(info.models))
            const filtered = op.vision ? allModels.filter((m) => m.capabilities.input.image === true) : allModels
            const sorted = op.vision
              ? sortVisionModels(filtered)
              : [...filtered].sort((a, b) =>
                  `${a.providerID}/${a.id}`.localeCompare(`${b.providerID}/${b.id}`),
                )
            // F6: the session provider's models come first so the model does not pick a refused one.
            const sessionProviderID = (ctx.extra as { model?: Provider.Model } | undefined)?.model?.providerID
            const allowCrossProvider =
              (yield* config.get()).supervisor?.allow_cross_provider_models === true
            const onSessionProvider = (m: { providerID: string }) =>
              sessionProviderID !== undefined && m.providerID === sessionProviderID
            const ordered =
              sessionProviderID === undefined
                ? sorted
                : [...sorted.filter(onSessionProvider), ...sorted.filter((m) => !onSessionProvider(m))]
            const needsOptOut = (m: { providerID: string }) =>
              !allowCrossProvider && sessionProviderID !== undefined && !onSessionProvider(m)
            const limit = op.limit ?? 50
            const shown = ordered.slice(0, limit)
            const lines = shown.map(
              (m) =>
                `${m.providerID}/${m.id}${m.capabilities.input.image ? " (vision)" : ""}${needsOptOut(m) ? " (needs opt-out)" : ""}`,
            )
            const header = op.vision ? `Vision-capable models` : `Available models`
            const more =
              ordered.length > shown.length
                ? `\n... and ${ordered.length - shown.length} more (raise --limit)`
                : ""
            const optOutNote = ordered.some(needsOptOut)
              ? `\nModels marked "needs opt-out" run on another provider than this session; set "supervisor.allow_cross_provider_models": true to pass them as the supervisor "model" field (run or spawn).`
              : ""
            const output =
              shown.length === 0
                ? op.vision
                  ? "No vision-capable models are configured. Configure a vision model or use an OCR tool."
                  : "No models are configured."
                : `${header} (${shown.length} of ${ordered.length}):\n${lines.join("\n")}${more}\nPass any of these as the "model" field of supervisor run or spawn.${optOutNote}`
            return {
              title: header,
              metadata: {} as Metadata,
              output,
            }
          }

          // Nesting guard (see subagentDepthLimit). Breadth is not limited here. Checkpoint writer
          // and workflow spawns do not go through this tool and are not affected.
          if (op.action === "run" || op.action === "spawn") {
            const cfg = yield* config.get()
            // No new subagent while the tree is at or over its spend cap.
            // Hordecode: the daily cap also blocks a spawn, whichever cap is
            // closer to its limit.
            const treeLimit = cfg.limits?.max_cost_usd
            const dailyLimit = cfg.limits?.daily_max_cost_usd
            if (treeLimit !== undefined || dailyLimit !== undefined) {
              const budget = yield* Budget.treeBudget(sessions, ctx.sessionID)
              const caps: Budget.SpendCap[] = []
              if (treeLimit !== undefined) {
                caps.push({
                  kind: "tree",
                  key: budget.rootID,
                  limit: Budget.effectiveLimit(budget.rootID, treeLimit),
                  cost: budget.spend.cost,
                })
              }
              if (dailyLimit !== undefined && Option.isSome(database)) {
                const dayStart = Budget.localDayStart(Date.now())
                caps.push({
                  kind: "daily",
                  key: `daily:${dayStart}`,
                  limit: Budget.effectiveLimit(`daily:${dayStart}`, dailyLimit),
                  cost: yield* Budget.dailyCost(database.value.db, dayStart),
                })
              }
              const breached = Budget.stricterCap(caps.filter((cap) => Budget.atLeast(cap.cost, cap.limit)))
              if (breached) {
                return yield* Effect.die(
                  new Error(
                    breached.kind === "daily"
                      ? Budget.dailyStopText(breached.cost, breached.limit)
                      : Budget.budgetStopText(budget.spend, breached.limit),
                  ),
                )
              }
            }
            const limit = subagentDepthLimit(cfg.subagent_depth)
            const depth = yield* subagentDepthOf(sessions, supervisorReg, ctx.sessionID, limit)
            if (depth >= limit) {
              // A capacity refusal, not an argument error: the model should not retry with other input.
              return yield* Effect.die(new Error(subagentDepthRefusal(limit)))
            }
          }

          // --- Worktree resume: restore original supervisor's workdir ---
          // If caller passed supervisor_id/supervisor_id, try to locate the original supervisor
          // and derive its workdir from the registry entry (entry.workdir) or the
          // stored session directory (session.workdir/directory). The resumed spawn
          // must run in that directory, not the current session's directory, or it
          // will produce false negatives in worktree-based workflows.
          // Resume (opencode task.ts task_id semantics): supervisor_id in run/spawn names an
          // existing subagent supervisor. Its subagent session is reused, so the new prompt
          // is appended to that session and the model sees its prior messages and tool outputs.
          // The supervisor id is kept (no new id, no new child session).
          //   - unknown supervisor_id -> explicit error; nothing is spawned
          //   - target running/pending -> explicit error; use wait or send
          //   - persistent peer (mode !== "subagent") -> explicit error; use send. The prompt is
          //     never silently dropped.
          //   - finished subagent -> resume in its own session; subagent_type must match its agent
          // Omitting supervisor_id always starts a new supervisor.
          const resumeID = op.supervisor_id ?? op.supervisorID
          let resumeTarget:
            | { sessionID: SessionID; supervisorID: string; parentSupervisorID?: string; workdir?: string; agent: string }
            | undefined
          let resumeModel:
            | { providerID: ReturnType<typeof toLegacyProviderID>; modelID: ReturnType<typeof toLegacyModelID> }
            | undefined
          let resumeVariant: string | undefined
          if (resumeID && (op.action === "run" || op.action === "spawn")) {
            const found = yield* findSupervisor(resumeID).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (!found) {
              return yield* Effect.die(
                new Tool.InvalidArgumentsError({
                  tool: id,
                  detail: `unknown supervisor_id ${resumeID}; omit supervisor_id to start a new run`,
                }),
              )
            }
            const entry = found.entry
            if (entry.status === "running" || entry.status === "pending") {
              return yield* Effect.die(
                new Tool.InvalidArgumentsError({
                  tool: id,
                  detail: `supervisor ${entry.supervisorID} is still ${entry.status}; use wait to collect its result or send to message it`,
                }),
              )
            }
            if (entry.mode !== "subagent") {
              return yield* Effect.die(
                new Tool.InvalidArgumentsError({
                  tool: id,
                  detail: `supervisor ${entry.supervisorID} is a peer and run/spawn cannot resume it; the prompt was not delivered. Use the send action with to_supervisor_id "${entry.supervisorID}".`,
                }),
              )
            }
            if (op.subagent_type !== undefined && op.subagent_type !== entry.agent) {
              return yield* Effect.die(
                new Tool.InvalidArgumentsError({
                  tool: id,
                  detail: `supervisor ${entry.supervisorID} is a "${entry.agent}" subagent; resume it with subagent_type "${entry.agent}" or omit supervisor_id`,
                }),
              )
            }
            // Restore the original workdir (worktree) so the resumed turn runs where it ran before.
            const origSession = yield* sessions.get(found.sessionID).pipe(Effect.catch(() => Effect.succeed(undefined)))
            resumeModel =
              op.model || !origSession?.model
                ? undefined
                : {
                    providerID: toLegacyProviderID(origSession.model.providerID),
                    modelID: toLegacyModelID(origSession.model.id),
                  }
            resumeVariant = resumeModel && origSession?.model?.variant !== "default" ? origSession?.model?.variant : undefined
            const entryWorkdir = (entry as Supervisor & { workdir?: string }).workdir
            const sessionWorkdir = origSession?.directory as string | undefined
            resumeTarget = {
              sessionID: found.sessionID,
              supervisorID: entry.supervisorID,
              parentSupervisorID: entry.parentSupervisorID,
              workdir: entryWorkdir ?? sessionWorkdir ?? undefined,
              agent: entry.agent,
            }
          }

          const agentType = op.subagent_type ?? resumeTarget?.agent ?? "general"
          const agentNote =
            op.subagent_type === undefined ? `subagent_type omitted; using "${agentType}".` : ""

          // op.action === "run" or "spawn"
          if (!ctx.extra?.bypassAgentCheck) {
            yield* ctx.ask({
              permission: id,
              patterns: [agentType],
              always: ["*"],
              metadata: {
                description: op.description ?? agentType,
                subagent_type: agentType,
                action: op.action,
              },
            })
          }
          const next = yield* agent.get(agentType).pipe(
            Effect.catch(() => Effect.succeed(undefined)),
          )
          if (!next) {
            return yield* Effect.die(
              new Tool.InvalidArgumentsError({
                tool: id,
                detail: `Unknown agent type "${agentType}". Valid subagent_type values are listed in the supervisor tool description.`,
              }),
            )
          }

          let promptText = op.prompt!

          // Inject checkpoint summaries for context="state" mode: prepend the
          // parent session's latest checkpoint as a <session-state> block.
          if (op.context === "state") {
            const latest = yield* checkpoint
              .loadLatest(ctx.sessionID)
              .pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (latest) {
              promptText =
                [
                  "<session-state>",
                  "Here is a summary of the parent session's progress:",
                  "",
                  latest,
                  "</session-state>",
                  "",
                ].join("\n") + promptText
            }
            // If no checkpoint, fall through -- child gets just the prompt (same as "none")
          }

          const background = op.action === "spawn"

          const fallbackModel = (ctx.extra as { model?: Provider.Model } | undefined)?.model
          const cfg = yield* config.get()
          // F6: a literal model chosen by the model stays on the session provider unless the user opted out.
          if (op.model && fallbackModel && cfg.supervisor?.allow_cross_provider_models !== true) {
            const refusal = yield* ModelValue.crossProviderRefusal(provider, op.model, fallbackModel.providerID)
            if (refusal) {
              return yield* Effect.die(new Tool.RefusalError({ detail: refusal }))
            }
          }
          // op.model may be a model_groups name: an unknown group warns and falls back to the agent model.
          // The agent model resolves its own group (agent.modelRef) per spawn, as prompt turns do.
          const opModel = op.model
            ? yield* ModelValue.resolveModelValue(provider, op.model, { agent: next.name }, next.model?.providerID, {
                validateLiteral: true,
              })
            : undefined
          const resolvedModel = opModel ?? (yield* ModelValue.agentModel(provider, next))
          const model =
            resumeModel ??
            (resolvedModel
              ? {
                  providerID: toLegacyProviderID(resolvedModel.providerID),
                  modelID: toLegacyModelID(resolvedModel.modelID),
                }
              : fallbackModel
                  ? {
                      providerID: toLegacyProviderID(fallbackModel.providerID),
                      modelID: toLegacyModelID(fallbackModel.id),
                    }
                  : undefined)

          // opencode v1.19.6 tool/task.ts:209: the caller's reasoning level goes along with the caller's model, never to
          // a model that the agent or the call names.
          const callerVariant = (ctx.extra as { variant?: string } | undefined)?.variant
          let spawnVariant = resumeModel ? resumeVariant : resolvedModel ? undefined : callerVariant

          let spawnContext = op.context ?? "none"
          let spawnAgentType = next.name
          let spawnModel = model
          let forkContext: ForkContext | undefined
          let forkNotice = ""
          let downgradedToState = false

          // Hordecode bounded fork; ask path tool/session.ts:211-231.
          if (spawnContext === "fork") {
            const downgradeToState = (reason: string) => {
              spawnContext = "state"
              downgradedToState = true
              forkNotice = `note: context "fork" downgraded to "state": ${reason}`
            }
            const parentMsgs = yield* sessions.messages({ sessionID: ctx.sessionID, agentID: "*" })
            const pick = selectForkSlice(parentMsgs, ctx.sessionID)
            const buildPrefix = prefixCaptureRef.current
            if (op.action !== "spawn") {
              downgradeToState("fork is available on spawn only")
            } else if (!pick || !pick.model) {
              downgradeToState("parent session has no forkable history")
            } else if (!buildPrefix) {
              downgradeToState("prefix capture is unavailable")
            } else {
              const prefix = yield* buildPrefix({
                sessionID: ctx.sessionID,
                agentName: pick.agentName,
                providerID: pick.model.providerID,
                modelID: pick.model.modelID,
                msgs: pick.mainMsgs,
              })
              const inheritedMessages = trimTrailingToolCall(prefix.inheritedMessages)
              const estimate = estimateForkTokens({
                system: prefix.system,
                tools: prefix.tools,
                messages: inheritedMessages,
              })
              const resolvedWindow = resolvedModel
                ? yield* provider
                    .getModel(resolvedModel.providerID as never, resolvedModel.modelID as never)
                    .pipe(Effect.map((m) => m.limit.context), Effect.catch(() => Effect.succeed(undefined)))
                : fallbackModel?.limit.context
              const window = resolvedWindow
              if (window && estimate > 0.5 * window) {
                downgradeToState(
                  `fork needs ~${estimate} tokens over 50% of the ${window}-token window`,
                )
              } else {
                const parentProviderID = toLegacyProviderID(pick.model.providerID as never)
                const parentModelID = toLegacyModelID(pick.model.modelID as never)
                forkContext = {
                  system: prefix.system,
                  tools: prefix.tools,
                  parentPermission: prefix.parentPermission,
                  inheritedMessages,
                  watermarkMsgID: pick.watermark as ForkContext["watermarkMsgID"],
                  model: { providerID: parentProviderID, modelID: parentModelID },
                }
                spawnAgentType = pick.agentName
                spawnModel = { providerID: parentProviderID, modelID: parentModelID }
                spawnVariant = callerVariant
                promptText = forkTaskPrompt(promptText)
              }
            }
            if (downgradedToState) {
              const latest = yield* checkpoint
                .loadLatest(ctx.sessionID)
                .pipe(Effect.catch(() => Effect.succeed(undefined)))
              if (latest) {
                promptText =
                  [
                    "<session-state>",
                    "Here is a summary of the parent session's progress:",
                    "",
                    latest,
                    "</session-state>",
                    "",
                  ].join("\n") + promptText
              }
            }
          }

          let effectiveTaskId = op.task_id
          let taskNotice = ""
          if (op.task_id) {
            const own = yield* tasks.get({ session_id: ctx.sessionID, id: op.task_id }).pipe(
              Effect.catch(() => Effect.succeed(undefined)),
            )
            // A nested subagent may bind a task owned by an ancestor session; resolve it through
            // the parent chain, as the task tool does (tool/task.ts findTaskInParents).
            const existing = own ?? (yield* findTaskInParents(tasks, sessions, op.task_id, ctx.sessionID, 0))
            if (!existing) {
              effectiveTaskId = undefined
              taskNotice = `note: task_id "${op.task_id}" does not exist in this session; ran ad-hoc. Create it with the \`task\` tool first, or omit task_id.`
            }
          }

          const supervisor = yield* requireSupervisor()
          // Resume targets the existing child session and supervisor row; a new run
          // spawns under the caller's session as before.
          const spawnTarget = resumeTarget
            ? {
                sessionID: resumeTarget.sessionID,
                parentSessionID: ctx.sessionID,
                ownsSession: true,
                resumeSupervisorID: resumeTarget.supervisorID,
                parentSupervisorID: resumeTarget.parentSupervisorID,
              }
            : { sessionID: ctx.sessionID, parentSupervisorID: ctx.supervisorID }
          // Breadth limit (see maxSubagentsLimit), per session tree.
          const rootSessionID = yield* rootSessionOf(sessions, ctx.sessionID)
          const slotLimit = maxSubagentsLimit(cfg.supervisor?.max_subagents)
          const subagentSlot = yield* acquireSubagentSlot(supervisorReg, rootSessionID, slotLimit)
          if (!subagentSlot) {
            return yield* Effect.die(new Error(subagentBreadthRefusal(slotLimit)))
          }
          const spawnResult = yield* supervisor.spawn({
            mode: "subagent",
            ...spawnTarget,
            agentType: spawnAgentType,
            description: op.description!,
            task: promptText,
            context: spawnContext,
            // MiMo 0.1.12 tool/actor.ts:800 passes the agent allowlist as the spawn whitelist.
            tools: next.toolAllowlist ? [...next.toolAllowlist] : "INHERIT",
            model: spawnModel,
            variant: spawnVariant,
            ...(forkContext ? { forkContext } : {}),
            background,
            task_id: effectiveTaskId,
            // Step cap: the agent's configured steps; unset means no cap (the loop fallback is Infinity).
            steps: next.steps,
            format: op.output_schema
              ? { type: "json_schema" as const, schema: op.output_schema, retryCount: 2 }
              : undefined,
            lifecycle: "ephemeral",
            ...(resumeTarget?.workdir ? { cwd: resumeTarget.workdir } : {}),
            onReady: (info) =>
              ctx
                .metadata({
                  title: op.description,
                  metadata: {
                    sessionId: info.sessionID,
                    sessionID: info.sessionID,
                    supervisorId: info.supervisorID,
                    supervisorID: info.supervisorID,
                    model,
                    background,
                  } as unknown as Metadata,
                })
                .pipe(Effect.ignore),
          }).pipe(
            // A failed spawn frees its slot at once; a started subagent frees it when its outcome
            // resolves (success, failure, cancel or interrupt all resolve it, supervisor/src/spawn.ts).
            Effect.onExit((exit) => {
              if (!Exit.isSuccess(exit)) return subagentSlot.release
              subagentSlot.bind(exit.value.sessionID, exit.value.supervisorID)
              return Deferred.await(exit.value.outcome).pipe(
                Effect.ensuring(subagentSlot.release),
                Effect.forkDetach,
                Effect.asVoid,
              )
            }),
          )

          if (op.action === "spawn") {
            return {
              title: "supervisor spawn",
              metadata: { sessionId: spawnResult.sessionID, sessionID: spawnResult.sessionID, supervisorId: spawnResult.supervisorID, supervisorID: spawnResult.supervisorID, model: spawnModel, background } as Metadata,
              output:
                (taskNotice ? taskNotice + "\n" : "") +
                (resumeTarget ? resumeNote(resumeTarget.supervisorID, resumeTarget.sessionID) + "\n" : "") +
                (agentNote ? agentNote + "\n" : "") +
                (forkNotice ? forkNotice + "\n" : "") +
                `Background supervisor started. supervisor_id: ${spawnResult.supervisorID}\nThe result will be delivered as a notification when complete.`,
            }
          }

          // op.action === "run": blocking path -- await the authoritative
          // `outcome` Deferred. It is resolved in spawn's onSuccess AFTER the
          // preStop loop AND the completion gate (but before the fire-and-forget
          // postStop loop), so the parent sees the reconciled status/summary.
          // Port of supervisor.ts:777-796: on parent abort, cancel the child so
          // it is not orphaned (was missing -- child kept running after parent
          // abort).
          // The abort listener runs outside the fiber, so the cancel runs with the captured context
          // (instance and logger); a bare runFork logged an InstanceRef warning onto the TUI screen.
          const runFork = Effect.runForkWith(yield* Effect.context())
          function cancelHandler() {
            runFork(supervisor.cancel(spawnResult.sessionID, spawnResult.supervisorID, "graceful"))
          }
          const outcome = yield* Effect.acquireUseRelease(
            Effect.sync(() => {
              ctx.abort.addEventListener("abort", cancelHandler)
            }),
            () =>
              Deferred.await(spawnResult.outcome).pipe(
                Effect.timeout(op.timeout_ms ?? 600_000),
                // Back to mimocode-0.1.12 tool/actor.ts:840. Catching every cause reported a user
                // interrupt or a defect as "did not complete within timeout".
                Effect.catchTag("TimeoutError", () =>
                  Effect.sync(() => {
                    // Orchestration plan 2b: the child keeps running; its finish now reaches the parent inbox.
                    handedOffOnTimeout.add(spawnResult.supervisorID)
                    return { status: "timeout" as const }
                  }),
                ),
              ),
            () =>
              Effect.sync(() => {
                ctx.abort.removeEventListener("abort", cancelHandler)
              }),
          )

          if (outcome.status === "failure") {
            return yield* Effect.die(new Error(`Tool execution failed: ${outcome.error ?? "unknown"}`))
          }

          const resultText =
            outcome.status === "success"
              ? outcome.structured !== undefined
                ? JSON.stringify(outcome.structured)
                : (outcome.finalText ?? "(no output)")
              : outcome.status === "timeout"
                ? // "did not complete" read as stopped; the child keeps running
                  // (same as mimocode-0.1.12 actor.ts:861), so say so and how to collect it.
                  "<timeout>still running after the wait timeout; it was not stopped. Its result will arrive in your inbox when it finishes; action=wait collects it sooner, action=cancel stops it.</timeout>"
                : outcome.status === "cancelled"
                  ? "<cancelled>task was cancelled</cancelled>"
                  : ""
          const statusAttr = supervisorResultStatusAttr(outcome)
          const summaryAttr =
            outcome.status === "success" && outcome.reportedSummary
              ? ` summary="${String(outcome.reportedSummary).replace(/\s+/g, " ").replace(/"/g, "'").trim()}"`
              : ""
          return {
            title: "supervisor run",
            metadata: { sessionId: spawnResult.sessionID, sessionID: spawnResult.sessionID, supervisorId: spawnResult.supervisorID, supervisorID: spawnResult.supervisorID, model: spawnModel, background } as Metadata,
            output: [
              ...(taskNotice ? [taskNotice, ""] : []),
              ...(resumeTarget ? [resumeNote(resumeTarget.supervisorID, resumeTarget.sessionID), ""] : []),
              ...(agentNote ? [agentNote, ""] : []),
              `supervisor_id: ${spawnResult.supervisorID} (for resuming to continue this task if needed)`,
              "",
              `<supervisor_result${statusAttr}${summaryAttr}>`,
              resultText,
              "</supervisor_result>",
            ].join("\n"),
          }
        }).pipe(Effect.orDie),
    }
  }),
)
