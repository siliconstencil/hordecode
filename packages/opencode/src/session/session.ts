import { exec } from "child_process"
import { HarnessEnv } from "@opencode-ai/core/session/harness-env"
import { promisify } from "util"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { Slug } from "@opencode-ai/shared/util/slug"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { classifySessionListing } from "@opencode-ai/core/session/visibility"
import { Log } from "@opencode-ai/core/util"
import { Scheduler } from "@opencode-ai/cron"
import { BusEvent } from "@opencode-ai/bus/bus-event"
import z from "zod"

const asyncExec = promisify(exec)

export type ScheduledPromptOrigin = {
  kind: "cron"
  taskId: string
  kindOfTask: "cron" | "loop"
  firedAt?: string
}

// Cron fires through the SessionPrompt service mounted by the app layer. The
// core module is not imported here: its copy carries a different service tag
// and is reserved for the supervisor's isolated layer. Mirrors
// core/src/session/prompt.ts:3286.
export const injectScheduledPrompt = Effect.fn("Session.injectScheduledPrompt")(function* (input: {
  sessionID: SessionID
  value: string
  origin: ScheduledPromptOrigin
  priority?: "later" | "next" | "now"
  isMeta?: boolean
}) {
  const { SessionPrompt } = yield* Effect.promise(() => import("@/session/prompt"))
  const prompt = yield* SessionPrompt.Service
  yield* prompt.prompt({
    sessionID: input.sessionID,
    source: "hook",
    parts: [
      {
        type: "text",
        text: input.value,
        synthetic: input.isMeta ?? true,
        metadata: {
          origin: input.origin,
          priority: input.priority ?? "later",
        },
      },
    ],
  })
})

import { serviceUse } from "@opencode-ai/core/effect/service-use"
import path from "path"
import { BackgroundJob } from "@/background/job"
import { Decimal } from "decimal.js"
import type { ProviderMetadata, Usage } from "@opencode-ai/llm"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Database } from "@opencode-ai/core/database/database"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionV2 } from "@opencode-ai/core/session"
import * as SessionExecutionLocal from "@opencode-ai/core/session/execution/local"
// K6 (ruling 4): removed the locationServiceMapLayer import; nothing in this file
// referenced it (verified by grep before the edit).

import { NotFoundError } from "@/storage/storage"
import { eq } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { and } from "drizzle-orm"
import { gte } from "drizzle-orm"
import { isNull } from "drizzle-orm"
import { desc } from "drizzle-orm"
import { like } from "drizzle-orm"
import { inArray } from "drizzle-orm"
import { lt } from "drizzle-orm"
import { or } from "drizzle-orm"
import type { SQL } from "drizzle-orm"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { HistoryFtsTable } from "@opencode-ai/core/history/fts.sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { MessageV2 } from "./message-v2"
import type { InstanceContext } from "../project/instance-context"
import { InstanceState } from "@/effect/instance-state"
import { InstanceRef, WorkspaceRef } from "@/effect/instance-ref"
import { Snapshot } from "@/snapshot"
import { ProjectV2 } from "@opencode-ai/core/project"
import { WorkspaceV2 } from "@opencode-ai/core/workspace"
import { SessionID, MessageID, PartID } from "./schema"

import type { Provider } from "@/provider/provider"
import { Global } from "@opencode-ai/core/global"
import { Effect, Layer, Option, Context, Schema, Types, Exit } from "effect"
import { NonNegativeInt, optional } from "@opencode-ai/core/schema"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SessionMessage } from "@opencode-ai/schema/session-message"
import { isShellApproved } from "@opencode-ai/cron/shell-approval"

const parentTitlePrefix = "New session - "
const childTitlePrefix = "Child session - "

export function isDefaultTitle(title: string) {
  return new RegExp(
    `^(${parentTitlePrefix}|${childTitlePrefix})\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
  ).test(title)
}

type SessionRow = typeof SessionTable.$inferSelect

export function fromRow(row: SessionRow): Info {
  const summary =
    row.summary_additions !== null || row.summary_deletions !== null || row.summary_files !== null
      ? {
          additions: row.summary_additions ?? 0,
          deletions: row.summary_deletions ?? 0,
          files: row.summary_files ?? 0,
          diffs: row.summary_diffs ?? undefined,
        }
      : undefined
  const share = row.share_url ? { url: row.share_url } : undefined
  const revert = row.revert
    ? {
        messageID: MessageID.make(row.revert.messageID),
        partID: row.revert.partID ? PartID.make(row.revert.partID) : undefined,
        snapshot: row.revert.snapshot,
        diff: row.revert.diff,
      }
    : undefined
  return {
    id: row.id,
    slug: row.slug,
    projectID: row.project_id,
    workspaceID: row.workspace_id ?? undefined,
    directory: row.directory,
    path: row.path ?? undefined,
    parentID: row.parent_id ?? undefined,
    title: row.title,
    titleSource: row.title_source,
    titleRevision: row.title_revision,
    agent: row.agent ?? undefined,
    model: row.model
      ? {
          id: ModelV2.ID.make(row.model.id),
          providerID: ProviderV2.ID.make(row.model.providerID),
          variant: row.model.variant,
        }
      : undefined,
    version: row.version,
    summary,
    cost: row.cost,
    tokens: {
      input: row.tokens_input,
      output: row.tokens_output,
      reasoning: row.tokens_reasoning,
      cache: {
        read: row.tokens_cache_read,
        write: row.tokens_cache_write,
      },
    },
    share,
    metadata: row.metadata ?? undefined,
    revert,
    permission: row.permission ? [...row.permission] : undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      compacting: row.time_compacting ?? undefined,
      archived: row.time_archived ?? undefined,
    },
  }
}

// Hordecode: a part whose usage the projector adds to the session row. The
// advisor display part carries its usage in metadata, every other usage-bearing
// part is a step-finish (r6 A2).
function partCarriesUsage(part: SessionV1.Part): boolean {
  if (part.type === "step-finish") return true
  const advisor = (part as { metadata?: { advisor?: { usage?: unknown } } }).metadata?.advisor?.usage
  return advisor !== undefined
}

export function toRow(info: Info) {
  return {
    id: info.id,
    project_id: info.projectID,
    workspace_id: info.workspaceID,
    parent_id: info.parentID,
    slug: info.slug,
    directory: info.directory,
    path: info.path,
    title: info.title,
    title_source: info.titleSource ?? (info.title ? "user" : "fallback"),
    title_revision: info.titleRevision ?? 0,
    agent: info.agent,
    model: info.model,
    version: info.version,
    share_url: info.share?.url,
    summary_additions: info.summary?.additions,
    summary_deletions: info.summary?.deletions,
    summary_files: info.summary?.files,
    summary_diffs: info.summary?.diffs,
    metadata: info.metadata,
    cost: info.cost ?? 0,
    tokens_input: (info.tokens ?? EmptyTokens).input,
    tokens_output: (info.tokens ?? EmptyTokens).output,
    tokens_reasoning: (info.tokens ?? EmptyTokens).reasoning,
    tokens_cache_read: (info.tokens ?? EmptyTokens).cache.read,
    tokens_cache_write: (info.tokens ?? EmptyTokens).cache.write,
    revert: info.revert
      ? {
          messageID: SessionMessage.ID.make(info.revert.messageID),
          partID: info.revert.partID,
          snapshot: info.revert.snapshot,
          diff: info.revert.diff,
        }
      : null,
    permission: info.permission,
    time_created: info.time.created,
    time_updated: info.time.updated,
    time_compacting: info.time.compacting,
    time_archived: info.time.archived,
  }
}

function getForkedTitle(title: string): string {
  const match = title.match(/^(.+) \(fork #(\d+)\)$/)
  if (match) {
    const base = match[1]
    const num = parseInt(match[2], 10)
    return `${base} (fork #${num + 1})`
  }
  return `${title} (fork #1)`
}

function sessionPath(worktree: string, cwd: string) {
  return path.relative(path.resolve(worktree), cwd).replaceAll("\\", "/")
}

const Summary = Schema.Struct({
  additions: Schema.Finite,
  deletions: Schema.Finite,
  files: Schema.Finite,
  diffs: optional(Schema.Array(Snapshot.FileDiff)),
})

const Tokens = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  reasoning: Schema.Finite,
  cache: Schema.Struct({
    read: Schema.Finite,
    write: Schema.Finite,
  }),
})

const EmptyTokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

const Share = Schema.Struct({
  url: Schema.String,
})

// Legacy HTTP accepted negative values here. Keep archive timestamps permissive
// while excluding non-finite values that cannot round-trip through JSON.
export const ArchivedTimestamp = Schema.Finite

const Time = Schema.Struct({
  created: NonNegativeInt,
  updated: NonNegativeInt,
  compacting: optional(NonNegativeInt),
  archived: optional(ArchivedTimestamp),
})

const Revert = Schema.Struct({
  messageID: MessageID,
  partID: optional(PartID),
  snapshot: optional(Schema.String),
  diff: optional(Schema.String),
})

const Model = Schema.Struct({
  id: ModelV2.ID,
  providerID: ProviderV2.ID,
  variant: optional(Schema.String),
})

export const Metadata = Schema.Record(Schema.String, Schema.Any)

export const TitleSource = Schema.Literals(["fallback", "generated", "user"])
export type TitleSource = typeof TitleSource.Type

export const TitleSnapshot = Schema.Struct({
  sessionID: SessionID,
  title: Schema.String,
  titleSource: TitleSource,
  titleRevision: NonNegativeInt,
}).annotate({ identifier: "TitleSnapshot" })
export type TitleSnapshot = typeof TitleSnapshot.Type

export const Info = Schema.Struct({
  id: SessionID,
  slug: Schema.String,
  projectID: ProjectV2.ID,
  workspaceID: optional(WorkspaceV2.ID),
  directory: Schema.String,
  path: optional(Schema.String),
  parentID: optional(SessionID),
  summary: optional(Summary),
  cost: optional(Schema.Finite),
  tokens: optional(Tokens),
  share: optional(Share),
  title: Schema.String,
  titleSource: optional(TitleSource),
  titleRevision: optional(NonNegativeInt),
  agent: optional(Schema.String),
  model: optional(Model),
  version: Schema.String,
  metadata: optional(Metadata),
  time: Time,
  permission: optional(PermissionV1.Ruleset),
  revert: optional(Revert),
}).annotate({ identifier: "Session" })
export type Info = Types.DeepMutable<Schema.Schema.Type<typeof Info>>

export const ProjectInfo = Schema.Struct({
  id: ProjectV2.ID,
  name: optional(Schema.String),
  worktree: Schema.String,
}).annotate({ identifier: "ProjectSummary" })
export type ProjectInfo = Types.DeepMutable<Schema.Schema.Type<typeof ProjectInfo>>

export const GlobalInfo = Schema.Struct({
  ...Info.fields,
  project: Schema.NullOr(ProjectInfo),
}).annotate({ identifier: "GlobalSession" })
export type GlobalInfo = Types.DeepMutable<Schema.Schema.Type<typeof GlobalInfo>>

export const CreateInput = Schema.optional(
  Schema.Struct({
    id: Schema.optional(SessionID),
    parentID: Schema.optional(SessionID),
    title: Schema.optional(Schema.String),
    agent: Schema.optional(Schema.String),
    model: Schema.optional(Model),
    metadata: Schema.optional(Metadata),
    permission: Schema.optional(PermissionV1.Ruleset),
    workspaceID: Schema.optional(WorkspaceV2.ID),
  }),
)
export type CreateInput = Types.DeepMutable<Schema.Schema.Type<typeof CreateInput>>

export const ForkInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
})
// Intended input for session.setTitle — handler uses UpdatePayload.title instead of this Struct directly (see groups/session.ts UpdatePayload and handlers/session.ts update).
export const SetTitleInput = Schema.Struct({
  sessionID: SessionID,
  title: Schema.String,
  expectedRevision: Schema.optional(NonNegativeInt),
  source: Schema.optional(TitleSource),
})
export type SetTitleInput = typeof SetTitleInput.Type
export type AutoTitleInput = {
  sessionID: SessionID
  title: string
  expectedRevision: number
  source?: "fallback" | "generated"
}

export class TitleRevisionError extends Schema.TaggedErrorClass<TitleRevisionError>()(
  "TitleRevisionError",
  {},
) {}

export class TitleConflictError extends Schema.TaggedErrorClass<TitleConflictError>()("TitleConflictError", {
  current: TitleSnapshot,
}) {
  toObject() {
    return { name: this.name, data: { current: this.current } }
  }
}
// Intended input for session.setArchived — handler decomposes UpdatePayload.time.archived instead of this Struct directly.
export const SetArchivedInput = Schema.Struct({
  sessionID: SessionID,
  time: Schema.optional(ArchivedTimestamp),
})
export const SetMetadataInput = Schema.Struct({
  sessionID: SessionID,
  metadata: Metadata,
})
// Intended input for session.setPermission — handler uses UpdatePayload.permission plus Permission.merge instead of this Struct directly.
export const SetPermissionInput = Schema.Struct({
  sessionID: SessionID,
  permission: PermissionV1.Ruleset,
})
export type ListInput = {
  directory?: string
  scope?: "project"
  path?: string
  workspaceID?: WorkspaceV2.ID
  roots?: boolean
  start?: number
  search?: string
  limit?: number
}

export type GlobalListInput = {
  directory?: string
  roots?: boolean
  start?: number
  cursor?: number
  search?: string
  limit?: number
  archived?: boolean
}

export type IDPrefixInput = {
  prefix: string
  limit?: number
}

export const Event = {
  Created: SessionV1.Event.Created,
  Updated: SessionV1.Event.Updated,
  Deleted: SessionV1.Event.Deleted,
  Diff: SessionV1.Event.Diff,
  Error: SessionV1.Event.Error,
  TryBestDetected: BusEvent.define(
    "session.try_best.detected",
    z.object({
      sessionID: z.string(),
      agentID: z.string().optional(),
      providerID: z.string(),
      modelID: z.string(),
      reason: z.enum(["edit_repeat", "bash_retry", "action_streak"]),
      evidence: z.object({
        tool: z.string(),
        path: z.string().optional(),
        command: z.string().optional(),
        count: z.number().int().positive(),
        similarity: z.number().min(0).max(1).optional(),
        action: z.enum(["edit", "verify"]).optional(),
      }),
    }),
  ) as unknown as BusEvent.Definition, // opencode/src/session/session.ts:347 (event definition shape)
}

export function plan(input: { slug: string; time: { created: number } }, instance: InstanceContext) {
  const base = instance.project.vcs
    ? path.join(instance.worktree, ".hordecode", "plans")
    : path.join(Global.Path.data, "plans")
  return path.join(base, [input.time.created, input.slug].join("-") + ".md")
}

// Anthropic splits cache writes by lifetime in `usage.cache_creation`; the AI SDK passes the raw usage object through
// provider metadata. Both fields are left out when the provider does not report them.
export function cacheWriteSplit(metadata: ProviderMetadata | undefined) {
  const raw = (metadata?.["anthropic"]?.["usage"] as { cache_creation?: Record<string, unknown> } | undefined)?.cache_creation
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined)
  const write5m = count(raw?.["ephemeral_5m_input_tokens"])
  const write1h = count(raw?.["ephemeral_1h_input_tokens"])
  return {
    ...(write5m === undefined ? {} : { write5m }),
    ...(write1h === undefined ? {} : { write1h }),
  }
}

export const getUsage = (input: { model: Provider.Model; usage: Usage; metadata?: ProviderMetadata }) => {
  const finite = (value: number) => (Number.isFinite(value) ? value : 0)
  const safe = (value: number) => Math.max(0, finite(value))
  const inputTokens = safe(input.usage.inputTokens ?? 0)
  const outputTokens = safe(input.usage.outputTokens ?? 0)
  const reasoningTokens = safe(input.usage.reasoningTokens ?? 0)

  const cacheReadInputTokens = safe(input.usage.cacheReadInputTokens ?? 0)
  const cacheWriteInputTokens = safe(
    Number(
      input.usage.cacheWriteInputTokens ??
        input.metadata?.["anthropic"]?.["cacheCreationInputTokens"] ??
        // google-vertex-anthropic returns metadata under "vertex" key
        // (AnthropicMessagesLanguageModel custom provider key from 'vertex.anthropic.messages')
        input.metadata?.["vertex"]?.["cacheCreationInputTokens"] ??
        // @ts-expect-error
        input.metadata?.["bedrock"]?.["usage"]?.["cacheWriteInputTokens"] ??
        // @ts-expect-error
        input.metadata?.["venice"]?.["usage"]?.["cacheCreationInputTokens"] ??
        0,
    ),
  )

  // AI SDK v6 normalized inputTokens to include cached tokens across all providers
  // (including Anthropic/Bedrock which previously excluded them). Always subtract cache
  // tokens to get the non-cached input count for separate cost calculation.
  const adjustedInputTokens = safe(inputTokens - cacheReadInputTokens - cacheWriteInputTokens)

  const total = input.usage.totalTokens

  const tokens = {
    total,
    input: adjustedInputTokens,
    output: safe(outputTokens - reasoningTokens),
    reasoning: reasoningTokens,
    cache: {
      write: cacheWriteInputTokens,
      read: cacheReadInputTokens,
      ...cacheWriteSplit(input.metadata),
    },
  }

  const contextTokens = inputTokens
  const costInfo =
    input.model.cost?.tiers
      ?.filter((item) => item.tier.type === "context" && contextTokens > item.tier.size)
      .sort((a, b) => b.tier.size - a.tier.size)[0] ??
    (input.model.cost?.experimentalOver200K && contextTokens > 200_000
      ? input.model.cost.experimentalOver200K
      : input.model.cost)
  // Anthropic bills one-hour cache writes at twice the base input price; the catalog cache_write is the five-minute price.
  const write1h = Math.min(tokens.cache.write1h ?? 0, tokens.cache.write)
  const totalNanoAiu = input.metadata?.["copilot"]?.["totalNanoAiu"]
  return {
    cost:
      typeof totalNanoAiu === "number" && Number.isFinite(totalNanoAiu) && totalNanoAiu >= 0
        ? new Decimal(totalNanoAiu).div(100_000_000_000).toNumber()
        : safe(
            new Decimal(0)
              .add(new Decimal(tokens.input).mul(finite(costInfo?.input ?? 0)).div(1_000_000))
              .add(new Decimal(tokens.output).mul(finite(costInfo?.output ?? 0)).div(1_000_000))
              .add(new Decimal(tokens.cache.read).mul(finite(costInfo?.cache?.read ?? 0)).div(1_000_000))
              .add(new Decimal(write1h).mul(finite(costInfo?.input ?? 0)).mul(2).div(1_000_000))
              .add(new Decimal(tokens.cache.write - write1h).mul(finite(costInfo?.cache?.write ?? 0)).div(1_000_000))
              // TODO: update models.dev to have better pricing model, for now:
              // charge reasoning tokens at the same rate as output tokens
              .add(new Decimal(tokens.reasoning).mul(finite(costInfo?.output ?? 0)).div(1_000_000))
              .toNumber(),
          ),
    tokens,
  }
}

export class BusyError extends Schema.TaggedErrorClass<BusyError>()("SessionBusyError", {
  sessionID: SessionID,
}) {}

export class SessionIDConflict extends Schema.TaggedErrorClass<SessionIDConflict>()("SessionIDConflict", {
  sessionID: SessionID,
}) {}

export type NotFound = NotFoundError

export interface Interface {
  readonly list: (input?: ListInput) => Effect.Effect<Info[]>
  readonly listGlobal: (input?: GlobalListInput) => Effect.Effect<GlobalInfo[]>
  readonly listByIDPrefix: (input: IDPrefixInput) => Effect.Effect<Info[]>
  readonly create: (input?: {
    id?: SessionID
    parentID?: SessionID
    title?: string
    agent?: string
    model?: Schema.Schema.Type<typeof Model>
    metadata?: typeof Metadata.Type
    permission?: PermissionV1.Ruleset
    workspaceID?: WorkspaceV2.ID
    // In-process only, not part of the HTTP CreateInput. Set by a caller that places a
    // child in its own directory (supervisor spawnPeer / spawnSubagent with cwd). Mirrors
    // packages/core/src/session/session.ts:579-598 (create honors input.directory).
    directory?: string
  }) => Effect.Effect<Info, SessionIDConflict>
  readonly fork: (input: { sessionID: SessionID; messageID?: MessageID }) => Effect.Effect<Info, NotFound>
  readonly touch: (sessionID: SessionID) => Effect.Effect<void>
  readonly get: (id: SessionID) => Effect.Effect<Info, NotFound>
  /** Bind the cron scheduler to this root session. Called only on an explicit
   * activation (a user turn), never on a background or tool read. */
  readonly activate: (id: SessionID) => Effect.Effect<void>
  readonly setTitle: (input: {
    sessionID: SessionID
    title: string
    expectedRevision?: number
    source?: TitleSource
  }) => Effect.Effect<TitleSnapshot, TitleRevisionError | TitleConflictError>
  readonly setTitleIfDefault: (input: AutoTitleInput) => Effect.Effect<boolean, TitleRevisionError | TitleConflictError>
  readonly setArchived: (input: { sessionID: SessionID; time?: number }) => Effect.Effect<void>
  readonly setMetadata: (input: typeof SetMetadataInput.Type) => Effect.Effect<void>
  readonly setAgentModel: (input: {
    sessionID: SessionID
    agent: string
    model: NonNullable<Info["model"]>
    time: number
  }) => Effect.Effect<void>
  readonly setPermission: (input: { sessionID: SessionID; permission: PermissionV1.Ruleset }) => Effect.Effect<void>
  readonly setRevert: (input: {
    sessionID: SessionID
    revert: Info["revert"]
    summary: Info["summary"]
  }) => Effect.Effect<void>
  readonly clearRevert: (sessionID: SessionID) => Effect.Effect<void>
  readonly setSummary: (input: { sessionID: SessionID; summary: Info["summary"] }) => Effect.Effect<void>
  readonly setShare: (input: { sessionID: SessionID; share: Info["share"] }) => Effect.Effect<void>
  readonly setWorkspace: (input: { sessionID: SessionID; workspaceID: Info["workspaceID"] }) => Effect.Effect<void>
  readonly diff: (sessionID: SessionID) => Effect.Effect<Snapshot.FileDiff[]>
  // TS1: whole-session counts from one aggregate, independent of the TUI's 100-message window.
  readonly counts: (sessionID: SessionID) => Effect.Effect<{
    turns: number
    steps: number
    createdAt: number | null
  }>
  readonly messages: (input: { sessionID: SessionID; limit?: number; agentID?: string }) => Effect.Effect<SessionV1.WithParts[], NotFound>
  readonly children: (parentID: SessionID) => Effect.Effect<Info[]>
  readonly remove: (sessionID: SessionID) => Effect.Effect<void, NotFound>
  readonly updateMessage: <T extends SessionV1.Info>(msg: T) => Effect.Effect<T>
  readonly removeMessage: (input: { sessionID: SessionID; messageID: MessageID }) => Effect.Effect<MessageID>
  readonly removePart: (input: { sessionID: SessionID; messageID: MessageID; partID: PartID }) => Effect.Effect<PartID>
  readonly getPart: (input: {
    sessionID: SessionID
    messageID: MessageID
    partID: PartID
  }) => Effect.Effect<SessionV1.Part | undefined>
  readonly updatePart: <T extends SessionV1.Part>(part: T) => Effect.Effect<T>
  readonly updatePartDelta: (input: {
    sessionID: SessionID
    messageID: MessageID
    partID: PartID
    field: string
    delta: string
  }) => Effect.Effect<void>
  /** Finds the first message matching the predicate, searching newest-first. */
  readonly findMessage: (
    sessionID: SessionID,
    predicate: (msg: SessionV1.WithParts) => boolean,
  ) => Effect.Effect<Option.Option<SessionV1.WithParts>, NotFound>
  readonly lastMainMessageID: (sessionID: SessionID) => Effect.Effect<MessageID | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Session") {}

export const use = serviceUse(Service)

export type Patch = Omit<Partial<Info>, "time" | "share" | "summary" | "revert" | "permission"> & {
  time?: Partial<Info["time"]>
  share?: Partial<NonNullable<Info["share"]>> | null
  summary?: Info["summary"] | null
  revert?: Info["revert"] | null
  permission?: Info["permission"] | null
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const database = yield* Database.Service
    const background = yield* BackgroundJob.Service
    const events = yield* EventV2Bridge.Service
    const flags = yield* RuntimeFlags.Service
    const cronSched = yield* Scheduler.Scheduler
    const bootCtx = yield* InstanceState.context
    const supervisorReg = yield* SupervisorRegistryService.Service

    const cronLog = Log.create({ service: "cron-bridge" })

    // The scheduler is one process-wide slot, so remember the session it is
    // currently bound to. A different root session must re-bind it (the
    // scheduler's same-dir start upgrades its callbacks) or that session's
    // jobs would stay dormant after a switch back.
    let cronStartedForSession: SessionID | undefined

    const isCronDisabled = () => {
      const v = process.env.HORDECODE_DISABLE_CRON
      if (!v) return false
      const s = v.trim().toLowerCase()
      return s !== "" && s !== "0" && s !== "false" && s !== "no" && s !== "off"
    }

    const startCronForSession = (
      sessionID: SessionID,
      directory: string,
    ) => {
      if (cronStartedForSession === sessionID) return Effect.void
      cronStartedForSession = sessionID
      cronLog.info("starting cron", { sessionID, directory })

      // Fires run detached on AppRuntime, outside the instance that started the
      // scheduler. Capture that instance here and provide it to every fire, so
      // session writes see the real project (upstream InstanceState.context dies
      // without an InstanceRef, effect/instance-state.ts:16).
      let instance: InstanceContext | undefined
      let workspace: WorkspaceV2.ID | undefined
      const withInstance = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.provideService(InstanceRef, instance),
          Effect.provideService(WorkspaceRef, workspace),
        )

      const onFire = (task: { id: string; prompt: string; kind?: string; shell?: string }) => {
        // Gate the cron wake site the same way as Inbox.send. If the user
        // just cancelled this session, do not fork a wake via
        // injectScheduledPrompt. The mark is cleared by the next
        // user-source SessionPrompt.prompt; the cron task remains in storage
        // and will fire on the tick after the user re-engages.
        import("@opencode-ai/inbox/interrupt-latch")
          .then(({ isInterrupted }) => {
            if (isInterrupted(sessionID)) {
              cronLog.info("cron.onFire: wake suppressed by interrupt latch", {
                sessionID,
                taskId: task.id,
              })
              return
            }
            return import("@/effect/app-runtime").then(({ AppRuntime }) => {
              AppRuntime.runPromise(
                withInstance(Effect.gen(function* () {
                  const resolveAtFireTime = yield* Effect.promise(() =>
                    import("@opencode-ai/cron/sentinel").then((m: any) => m.resolveAtFireTime),
                  ).pipe(Effect.map((fn: any) => fn as (p: string, d: string, s: string) => Promise<string>), Effect.orDie)
                  const firedAtISO = new Date().toISOString().replace(/\.\d{3}Z$/, "Z")
                  let value: string
                  if (task.shell && !isShellApproved(task.shell)) {
                    cronLog.warn("cron.onFire: shell command not approved, not executed", { sessionID, taskId: task.id })
                    value = `[cron fire @ ${firedAtISO}] Shell command not executed: \`${task.shell}\` was not approved in this session. A scheduled shell command runs only after it is scheduled through the cron tool and approved.`
                  } else if (task.shell) {
                    const result = yield* Effect.tryPromise({
                      try: () => asyncExec(task.shell!, { encoding: "utf-8", timeout: 30_000 }).then((r) => r.stdout),
                      catch: (e) => `ERROR: ${e instanceof Error ? e.message : String(e)}`,
                    }).pipe(Effect.catch((message) => Effect.succeed(message)))
                    value = `[cron fire @ ${firedAtISO}]\n\`\`\`shell\n${task.shell}\n\`\`\`\n\n${result}`
                  } else {
                    const resolved = yield* Effect.tryPromise(() =>
                      resolveAtFireTime(task.prompt, directory, sessionID),
                    ).pipe(Effect.orElseSucceed(() => task.prompt))
                    value = `[cron fire @ ${firedAtISO}] ${resolved}`
                  }
                  yield* injectScheduledPrompt({
                    sessionID,
                    value,
                    origin: {
                      kind: "cron",
                      taskId: task.id,
                      kindOfTask: (task.kind === "loop" ? "loop" : "cron") as "cron" | "loop",
                      firedAt: firedAtISO,
                    },
                    priority: "later",
                    isMeta: true,
                  })
                })) as Effect.Effect<void>,
              ).catch((err: unknown) =>
                cronLog.error("scheduled fire failed", { taskId: task.id, error: String(err) }),
              )
            })
          })
          .catch((err: unknown) =>
            cronLog.error("failed to import interrupt-latch or app-runtime", { error: String(err) }),
          )
      }

      const onLoopEnded = (e: { reason: string; prompt: string; via_keepalive?: boolean }) => {
        cronLog.info("loop_ended", {
          sessionID,
          reason: e.reason,
          prompt: e.prompt,
          via_keepalive: e.via_keepalive ?? false,
        })
      }

      return Effect.gen(function* () {
        instance = yield* InstanceRef
        workspace = yield* WorkspaceRef
      }).pipe(Effect.andThen(cronSched.start({
        workspaceRoot: directory,
        sessionID,
        isLoading: () => false,
        isKilled: () => isCronDisabled(),
        onFire,
        onLoopEnded,
      }))).pipe(
        Effect.tapError((e) => Effect.logWarning(`[cron start] ${e}`)),
        Effect.onExit((exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : Effect.sync(() => {
                if (cronStartedForSession === sessionID) cronStartedForSession = undefined
              }),
        ),
        // No fork: scheduler.start yields directly into the caller. Cron
        // hydration (lock acquire, hydrate, missed-task backfill) takes a
        // few hundred ms; Session.create is already a synchronous operation
        // from the caller's perspective, so the extra latency is fine.
        // The previous forkIn(scope) / forkDetach both let the hydration
        // fiber outlive the test scope and surface as `# Unhandled error
        // between tests` (causePrettyError on `All fibers interrupted`).
        // The underlying Scheduler is a process-wide singleton anyway, so
        // scope-tied cleanup is not needed for correctness.
        Effect.ignore,
        Effect.asVoid,
      )
    }

    // Durable file crons are project-wide and must keep firing without a user
    // prompt. Start one file-only runtime at service build; its synthetic id
    // owns no session tasks, so legacy/session tasks stay dormant until a user
    // turn activates their real session.
    yield* startCronForSession("__file_cron__" as SessionID, bootCtx.directory)

    const createNext = Effect.fn("Session.createNext")(function* (input: {
      id?: SessionID
      title?: string
      agent?: string
      model?: Schema.Schema.Type<typeof Model>
      parentID?: SessionID
      workspaceID?: WorkspaceV2.ID
      directory: string
      path?: string
      metadata?: typeof Metadata.Type
      permission?: PermissionV1.Ruleset
    }) {
      const ctx = yield* InstanceState.context
      // Child sessions inherit the parent's permission ruleset unless an explicit
      // one is supplied. Subagent/peer spawns keep the parent's permission
      // semantics (tool-visibility parity with the parent); parentID alone does
      // not auto-inherit in the spawn layer, so derive it here from the
      // persisted parent row.
      const permission = input.permission
        ? input.permission
        : input.parentID
          ? yield* db.select().from(SessionTable).where(eq(SessionTable.id, input.parentID)).get().pipe(
            Effect.map((row) => row?.permission ?? undefined),
            Effect.orDie,
          )
          : undefined
      const result: Info = {
        id: SessionID.descending(input.id),
        slug: Slug.create(),
        version: InstallationVersion,
        projectID: ctx.project.id,
        directory: input.directory,
        path: input.path,
        workspaceID: input.workspaceID,
        parentID: input.parentID,
        title: input.title ?? (input.parentID ? childTitlePrefix : parentTitlePrefix) + new Date().toISOString(),
        titleSource: input.title ? "user" : "fallback",
        titleRevision: 0,
        agent: input.agent,
        model: input.model,
        metadata: input.metadata,
        permission: permission ? [...permission] : undefined,
        cost: 0,
        tokens: EmptyTokens,
        time: {
          created: Date.now(),
          updated: Date.now(),
        },
      }
      yield* Effect.logInfo("created", result)
      // A session spawned under a harness session keeps the harness path mapping (shell env and prompt).
      // Fork-only: upstream v1.19.5 packages/opencode/src/session/session.ts:533 (the "created" log) is followed
      // directly by the Created event (:535); no per-session state is inherited there.
      if (result.parentID) HarnessEnv.inherit(result.parentID as never, result.id as never)

      yield* events.publish(SessionV1.Event.Created, { sessionID: result.id, info: result })

      yield* supervisorReg.register({
        sessionID: result.id,
        supervisorID: "main",
        mode: "main",
        parentSupervisorID: undefined,
        agent: "main",
        description: "main agent",
        contextMode: "full",
        contextWatermark: undefined,
        background: false,
        lifecycle: "persistent",
        tools: "INHERIT",
      }).pipe(Effect.ignore)

      // Root sessions no longer bind the Scheduler on create: binding is an
      // explicit activation (Session.activate), called from a user turn. A
      // background create must not take the process-wide scheduler away from
      // the session the user is actually prompting.

      return result
    })

    const get = Effect.fn("Session.get")(function* (id: SessionID) {
      const row = yield* db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie)
      if (!row) return yield* Effect.fail(new NotFoundError({ message: `Session not found: ${id}` }))
      const info = fromRow(row)
      return info
    })

    const activate = Effect.fn("Session.activate")(function* (id: SessionID) {
      if (isCronDisabled()) return
      const info = yield* get(id).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (!info || info.parentID) return
      yield* startCronForSession(info.id, info.directory)
    })

    const list = Effect.fn("Session.list")(function* (input?: ListInput) {
      const ctx = yield* InstanceState.context
      const rows = yield* listByProject(db, {
        projectID: ctx.project.id,
        experimentalWorkspaces: flags.experimentalWorkspaces,
        ...input,
        // SX1: exact directory by default, following mimocode-v0.1.11
        // packages/opencode/src/session/session.ts:868-871 (`eq(SessionTable.directory, ...)`).
        // Upstream opencode 9209c04370 (#24849) made the project/path-prefix the boundary;
        // Hordecode rejects that, so an omitted directory means the instance directory.
        directory: input?.directory ?? ctx.directory,
      })
      // SX1: one list admission for every surface; dream/distill roots and the
      // checkpoint writer are machinery, not rows. They stay reachable by id.
      return rows.filter((info) => classifySessionListing(info).renderable)
    })

    const listGlobal = Effect.fn("Session.listGlobal")(function* (input?: GlobalListInput) {
      const conditions: SQL[] = []
      if (input?.directory) conditions.push(eq(SessionTable.directory, input.directory))
      if (input?.roots) conditions.push(isNull(SessionTable.parent_id))
      if (input?.start) conditions.push(gte(SessionTable.time_updated, input.start))
      if (input?.cursor) conditions.push(lt(SessionTable.time_updated, input.cursor))
      if (input?.search) conditions.push(like(SessionTable.title, `%${input.search}%`))
      if (!input?.archived) conditions.push(isNull(SessionTable.time_archived))

      const query =
        conditions.length > 0
          ? db
              .select()
              .from(SessionTable)
              .where(and(...conditions))
          : db.select().from(SessionTable)
      const rows = yield* query
        .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
        .limit(input?.limit ?? 100)
        .all()
        .pipe(Effect.orDie)
      const ids = [...new Set(rows.map((row) => row.project_id))]
      const projects = new Map<string, ProjectInfo>()
      if (ids.length > 0) {
        const items = yield* db
          .select({ id: ProjectTable.id, name: ProjectTable.name, worktree: ProjectTable.worktree })
          .from(ProjectTable)
          .where(inArray(ProjectTable.id, ids))
          .all()
          .pipe(Effect.orDie)
        for (const item of items) {
          projects.set(item.id, {
            id: item.id,
            name: item.name ?? undefined,
            worktree: item.worktree,
          })
        }
      }
      // SX1: the same list admission applies to the global list surface.
      return rows
        .map((row) => ({ ...fromRow(row), project: projects.get(row.project_id) ?? null }))
        .filter((info) => classifySessionListing(info).renderable)
    })

    // SX3: CLI prefix resolution looks the id up in SQL, then admits candidates
    // through sessionInDirectory (MiMo 0.1.11 session.ts:868-871 exact-directory
    // rule, plus the root-ancestor walk). No page: a directory with more rows
    // than the old bound must not hide an older session.
    const listByIDPrefix = Effect.fn("Session.listByIDPrefix")(function* (input: IDPrefixInput) {
      const escaped = input.prefix.replace(/[\\%_]/g, (ch) => `\\${ch}`)
      const rows = yield* db
        .select()
        .from(SessionTable)
        .where(
          and(
            isNull(SessionTable.time_archived),
            or(
              eq(SessionTable.id, input.prefix as SessionID),
              sql`${SessionTable.id} LIKE ${escaped + "%"} ESCAPE '\\'`,
            ),
          ),
        )
        .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id))
        .limit(input.limit ?? 50)
        .all()
        .pipe(Effect.orDie)
      return rows.map(fromRow).filter((info) => classifySessionListing(info).renderable)
    })

    const children = Effect.fn("Session.children")(function* (parentID: SessionID) {
      const rows = yield* db
        .select()
        .from(SessionTable)
        .where(and(eq(SessionTable.parent_id, parentID)))
        .all()
        .pipe(Effect.orDie)
      return rows.map(fromRow)
    })

    const remove: Interface["remove"] = Effect.fnUntraced(function* (sessionID: SessionID) {
      const session = yield* get(sessionID)

      // `cancelBackgroundJobs` needs instance state; skip if unavailable
      // (e.g. broken sessions without instance state). All other failures
      // propagate so the caller sees the error instead of a silent true.
      const hasInstance = yield* InstanceState.directory.pipe(
        Effect.as(true),
        Effect.catchCause(() => Effect.succeed(false)),
      )
      if (hasInstance) yield* cancelBackgroundJobs(background, sessionID)

      const kids = yield* children(sessionID)
      for (const child of kids) {
        yield* remove(child.id)
      }

      // Fork addition: session history leaves with the session; memory files and memory_fts stay.
      const historyRows = yield* db
        .get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM history_fts WHERE session_id = ${sessionID}`)
        .pipe(Effect.orElseSucceed(() => ({ n: 0 })))
      yield* db
        .delete(HistoryFtsTable)
        .where(eq(HistoryFtsTable.session_id, sessionID))
        .run()
        .pipe(Effect.ignore)
      if ((historyRows?.n ?? 0) > 1000)
        yield* db.run(sql`INSERT INTO history_fts_idx(history_fts_idx) VALUES('optimize')`).pipe(Effect.ignore)

      HarnessEnv.clear(sessionID)
      yield* events.publish(SessionV1.Event.Deleted, { sessionID, info: session })
      yield* events.remove(sessionID)
    })

    const updateMessage = <T extends SessionV1.Info>(msg: T): Effect.Effect<T> =>
      Effect.gen(function* () {
        yield* events.publish(SessionV1.Event.MessageUpdated, { sessionID: msg.sessionID, info: msg })
        return msg
      }).pipe(Effect.withSpan("Session.updateMessage"))

    const updatePart = <T extends SessionV1.Part>(part: T): Effect.Effect<T> =>
      Effect.gen(function* () {
        yield* events.publish(SessionV1.Event.PartUpdated, {
          sessionID: part.sessionID,
          part: structuredClone(part),
          time: Date.now(),
        })
        // Hordecode: the projector applies this part's usage to the session row
        // but emits no session.updated, so the TUI cost lagged one turn. Publish
        // the refreshed session after any part that carries usage (r6 A2).
        if (partCarriesUsage(part)) yield* touch(part.sessionID)
        return part
      }).pipe(Effect.withSpan("Session.updatePart"))

    const getPart: Interface["getPart"] = Effect.fn("Session.getPart")(function* (input) {
      const row = yield* db
        .select()
        .from(PartTable)
        .where(
          and(
            eq(PartTable.session_id, input.sessionID),
            eq(PartTable.message_id, input.messageID),
            eq(PartTable.id, input.partID),
          ),
        )
        .get()
        .pipe(Effect.orDie)
      if (!row) return
      return {
        ...row.data,
        id: row.id,
        sessionID: row.session_id,
        messageID: row.message_id,
      } as SessionV1.Part
    })

    const create = Effect.fn("Session.create")(function* (input?: {
      id?: SessionID
      parentID?: SessionID
      title?: string
      agent?: string
      model?: Schema.Schema.Type<typeof Model>
      metadata?: typeof Metadata.Type
      permission?: PermissionV1.Ruleset
      workspaceID?: WorkspaceV2.ID
      directory?: string
    }) {
      const ctx = yield* InstanceState.context
      const workspace = yield* InstanceState.workspaceID
      // An in-process directory overrides the instance directory, as the core twin does
      // (packages/core/src/session/session.ts:588, `input?.directory ?? instance dir`).
      // Upstream opencode-1.19.0 has no such input and always uses ctx.directory.
      const directory = input?.directory ?? ctx.directory
      if (input?.id) {
        const id = SessionID.descending(input.id)
        const existing = yield* db.select().from(SessionTable).where(eq(SessionTable.id, id)).get().pipe(Effect.orDie)
        if (existing) return yield* new SessionIDConflict({ sessionID: id })
      }
      return yield* createNext({
        id: input?.id,
        parentID: input?.parentID,
        directory,
        path: sessionPath(ctx.worktree, directory),
        title: input?.title,
        agent: input?.agent,
        model: input?.model,
        metadata: input?.metadata,
        permission: input?.permission,
        workspaceID: input?.workspaceID ?? workspace,
      })
    })

    const fork = Effect.fn("Session.fork")(function* (input: { sessionID: SessionID; messageID?: MessageID }) {
      const ctx = yield* InstanceState.context
      const original = yield* get(input.sessionID)
      const title = getForkedTitle(original.title)
      const session = yield* createNext({
        directory: ctx.directory,
        path: sessionPath(ctx.worktree, ctx.directory),
        workspaceID: original.workspaceID,
        title,
        metadata: structuredClone(original.metadata),
      })
      const msgs = yield* messages({ sessionID: input.sessionID })
      const target = input.messageID ? msgs.findIndex((msg) => msg.info.id === input.messageID) : msgs.length
      const idMap = new Map<string, MessageID>()

      for (const msg of msgs.slice(0, target < 0 ? msgs.length : target)) {
        const newID = MessageID.ascending()
        idMap.set(msg.info.id, newID)

        const parentID = msg.info.role === "assistant" && msg.info.parentID ? idMap.get(msg.info.parentID) : undefined
        const cloned = yield* updateMessage({
          ...msg.info,
          sessionID: session.id,
          id: newID,
          ...(parentID && { parentID }),
        })

        for (const part of msg.parts) {
          const p: SessionV1.Part = {
            ...part,
            id: PartID.ascending(),
            messageID: cloned.id,
            sessionID: session.id,
          }
          if (p.type === "compaction" && p.tail_start_id) {
            p.tail_start_id = idMap.get(p.tail_start_id)
          }
          yield* updatePart(p)
        }
      }
      return session
    })

    const patch = (sessionID: SessionID, info: Patch) =>
      Effect.gen(function* () {
        const current = yield* get(sessionID)
        const next = {
          ...current,
          ...info,
          time: info.time ? { ...current.time, ...info.time } : current.time,
          share: info.share === null ? undefined : info.share ? { ...current.share, ...info.share } : current.share,
          summary: info.summary === null ? undefined : (info.summary ?? current.summary),
          revert: info.revert === null ? undefined : (info.revert ?? current.revert),
          permission: info.permission === null ? undefined : (info.permission ?? current.permission),
        } as Info
        yield* events.publish(SessionV1.Event.Updated, { sessionID, info: next })
      })

    const touch = Effect.fn("Session.touch")(function* (sessionID: SessionID) {
      yield* patch(sessionID, { time: { updated: Date.now() } }).pipe(Effect.orDie)
    })

    const titleSnapshot = (info: Info): TitleSnapshot => ({
      sessionID: info.id,
      title: info.title,
      titleSource: info.titleSource ?? (info.title ? "user" : "fallback"),
      titleRevision: info.titleRevision ?? 0,
    })

    // Read, arbitrate and write share one immediate transaction: no
    // process-local mutex can arbitrate a second SQLite connection.
    const writeTitle = (
      input: { sessionID: SessionID; title: string; expectedRevision?: number },
      source: TitleSource,
      mode: "initial" | "machine" = "initial",
    ) =>
      Effect.gen(function* () {
        const result = yield* db
          .transaction(
            (tx) =>
              Effect.gen(function* () {
                const row = yield* tx
                  .select()
                  .from(SessionTable)
                  .where(eq(SessionTable.id, input.sessionID))
                  .get()
                  .pipe(Effect.orDie)
                if (!row)
                  return yield* Effect.die(new NotFoundError({ message: `Session not found: ${input.sessionID}` }))
                const current = titleSnapshot(fromRow(row))
                const expectedRevision = input.expectedRevision ?? current.titleRevision
                if (source === "user") {
                  if (expectedRevision > current.titleRevision)
                    return { ok: false as const, error: new TitleRevisionError() }
                  if (expectedRevision < current.titleRevision && current.titleSource === "user")
                    return { ok: false as const, error: new TitleConflictError({ current }) }
                } else if (
                  current.titleSource === "user" ||
                  (mode === "initial" && current.titleSource !== "fallback") ||
                  expectedRevision !== current.titleRevision
                )
                  return { ok: true as const, snapshot: false as const }
                // Revision zero is uninitialized; the first fallback commit records completion even for identical text.
                if (
                  ((source === "fallback" && current.titleRevision > 0) || mode === "machine") &&
                  current.title === input.title
                )
                  return { ok: true as const, snapshot: false as const }
                if (current.titleRevision === Number.MAX_SAFE_INTEGER)
                  return yield* Effect.die(new RangeError("Title revision exhausted"))
                const next: TitleSnapshot = {
                  ...current,
                  title: input.title,
                  titleSource: source,
                  titleRevision: current.titleRevision + 1,
                }
                yield* tx
                  .update(SessionTable)
                  .set({ title: next.title, title_source: next.titleSource, title_revision: next.titleRevision })
                  .where(eq(SessionTable.id, input.sessionID))
                  .run()
                  .pipe(Effect.orDie)
                return { ok: true as const, snapshot: next }
              }),
            { behavior: "immediate" },
          )
          .pipe(Effect.orDie)
        if (result.ok) return result.snapshot
        return yield* Effect.fail(result.error)
      })

    const publishTitle = (snapshot: TitleSnapshot) =>
      Effect.gen(function* () {
        const current = yield* get(snapshot.sessionID).pipe(Effect.orDie)
        yield* events.publish(SessionV1.Event.Updated, {
          sessionID: snapshot.sessionID,
          info: {
            ...current,
            title: snapshot.title,
            titleSource: snapshot.titleSource,
            titleRevision: snapshot.titleRevision,
          },
        })
      })

    const setTitle = Effect.fn("Session.setTitle")(function* (input: {
      sessionID: SessionID
      title: string
      expectedRevision?: number
      source?: TitleSource
    }) {
      const written = yield* writeTitle(input, input.source ?? "user")
      if (written === false) return yield* Effect.die(new Error("User title write produced no snapshot"))
      yield* publishTitle(written)
      return written
    })

    const setTitleIfDefault = Effect.fn("Session.setTitleIfDefault")(
      function* (input: AutoTitleInput) {
        const snapshot = yield* writeTitle(input, input.source ?? "generated")
        if (snapshot === false) return false
        yield* publishTitle(snapshot)
        return true
      },
    )

    const setArchived = Effect.fn("Session.setArchived")(function* (input: { sessionID: SessionID; time?: number }) {
      yield* patch(input.sessionID, { time: { archived: input.time } }).pipe(Effect.orDie)
    })

    const setMetadata = Effect.fn("Session.setMetadata")(function* (input: typeof SetMetadataInput.Type) {
      yield* patch(input.sessionID, { metadata: input.metadata, time: { updated: Date.now() } }).pipe(Effect.orDie)
    })

    const setAgentModel = Effect.fn("Session.setAgentModel")(function* (input: {
      sessionID: SessionID
      agent: string
      model: NonNullable<Info["model"]>
      time: number
    }) {
      yield* patch(input.sessionID, {
        agent: input.agent,
        model: input.model,
        time: { updated: input.time },
      }).pipe(Effect.orDie)
    })

    const setPermission = Effect.fn("Session.setPermission")(function* (input: {
      sessionID: SessionID
      permission: PermissionV1.Ruleset
    }) {
      yield* patch(input.sessionID, { permission: [...input.permission], time: { updated: Date.now() } }).pipe(
        Effect.orDie,
      )
    })

    const setRevert = Effect.fn("Session.setRevert")(function* (input: {
      sessionID: SessionID
      revert: Info["revert"]
      summary: Info["summary"]
    }) {
      yield* patch(input.sessionID, {
        summary: input.summary,
        time: { updated: Date.now() },
        revert: input.revert,
      }).pipe(Effect.orDie)
    })

    const clearRevert = Effect.fn("Session.clearRevert")(function* (sessionID: SessionID) {
      yield* patch(sessionID, { time: { updated: Date.now() }, revert: null }).pipe(Effect.orDie)
    })

    const setSummary = Effect.fn("Session.setSummary")(function* (input: {
      sessionID: SessionID
      summary: Info["summary"]
    }) {
      yield* patch(input.sessionID, { time: { updated: Date.now() }, summary: input.summary }).pipe(Effect.orDie)
    })

    const setShare = Effect.fn("Session.setShare")(function* (input: { sessionID: SessionID; share: Info["share"] }) {
      yield* patch(input.sessionID, { share: input.share ?? null, time: { updated: Date.now() } }).pipe(Effect.orDie)
    })

    const setWorkspace = Effect.fn("Session.setWorkspace")(function* (input: {
      sessionID: SessionID
      workspaceID: Info["workspaceID"]
    }) {
      yield* patch(input.sessionID, { workspaceID: input.workspaceID, time: { updated: Date.now() } }).pipe(
        Effect.orDie,
      )
    })

    const diff = Effect.fn("Session.diff")(function* (sessionID: SessionID) {
      void sessionID
      return [] as Snapshot.FileDiff[]
    })

    const messages: Interface["messages"] = Effect.fn("Session.messages")(function* (input) {
      if (input.limit) {
        return (yield* MessageV2.page({ sessionID: input.sessionID, limit: input.limit, agentID: input.agentID }).pipe(
          Effect.provideService(Database.Service, database),
        )).items
      }

      const size = 50
      const result = [] as SessionV1.WithParts[]
      let before: string | undefined
      while (true) {
        const page = yield* MessageV2.page({ sessionID: input.sessionID, limit: size, before, agentID: input.agentID }).pipe(
          Effect.provideService(Database.Service, database),
        )
        if (page.items.length === 0) break
        for (let i = page.items.length - 1; i >= 0; i--) {
          const item = page.items[i]
          if (item) result.push(item)
        }
        if (!page.more || !page.cursor) break
        before = page.cursor
      }
      return result.reverse()
    })

    // TS1: one aggregate over the whole session; role and completion live in the
    // message JSON, so json_extract avoids loading rows. opencode 1.19.6 has no
    // equivalent counter (Hordecode-own feature).
    const counts: Interface["counts"] = Effect.fn("Session.counts")(function* (sessionID) {
      const rows = yield* db
        .select({
          turns: sql<number>`sum(case when json_extract(${MessageTable.data}, '$.role') = 'user' then 1 else 0 end)`,
          steps: sql<number>`sum(case when json_extract(${MessageTable.data}, '$.role') = 'assistant' and json_extract(${MessageTable.data}, '$.time.completed') is not null then 1 else 0 end)`,
          createdAt: sql<number | null>`min(${MessageTable.time_created})`,
        })
        .from(MessageTable)
        .where(eq(MessageTable.session_id, sessionID))
        .all()
        .pipe(Effect.orDie)
      const row = rows[0]
      return {
        turns: Number(row?.turns ?? 0),
        steps: Number(row?.steps ?? 0),
        createdAt: row?.createdAt ?? null,
      }
    })

    const removeMessage = Effect.fn("Session.removeMessage")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
    }) {
      yield* events.publish(SessionV1.Event.MessageRemoved, {
        sessionID: input.sessionID,
        messageID: input.messageID,
      })
      // Hordecode: r7 A2b -- the projector subtracted this message's usage, so
      // publish the refreshed session or the displayed total stays high.
      yield* touch(input.sessionID)
      return input.messageID
    })

    const removePart = Effect.fn("Session.removePart")(function* (input: {
      sessionID: SessionID
      messageID: MessageID
      partID: PartID
    }) {
      yield* events.publish(SessionV1.Event.PartRemoved, {
        sessionID: input.sessionID,
        messageID: input.messageID,
        partID: input.partID,
      })
      // Hordecode: r7 A2b -- the projector subtracted this part's usage, so
      // publish the refreshed session or the displayed total stays high.
      yield* touch(input.sessionID)
      return input.partID
    })

    const updatePartDelta = Effect.fnUntraced(function* (input: {
      sessionID: SessionID
      messageID: MessageID
      partID: PartID
      field: string
      delta: string
    }) {
      yield* events.publish(MessageV2.Event.PartDelta, input)
    })

    /** Finds the first message matching the predicate, searching newest-first. */
    const findMessage: Interface["findMessage"] = Effect.fn("Session.findMessage")(function* (sessionID, predicate) {
      const size = 50
      let before: string | undefined
      while (true) {
        const page = yield* MessageV2.page({ sessionID, limit: size, before }).pipe(
          Effect.provideService(Database.Service, database),
        )
        if (page.items.length === 0) break
        for (let i = page.items.length - 1; i >= 0; i--) {
          const item = page.items[i]
          if (item && predicate(item)) return Option.some(item)
        }
        if (!page.more || !page.cursor) break
        before = page.cursor
      }
      return Option.none<SessionV1.WithParts>()
    })

    const lastMainMessageID = Effect.fn("Session.lastMainMessageID")(function* (sessionID: SessionID) {
      const row = yield* db
        .select({ id: MessageTable.id })
        .from(MessageTable)
        .where(and(eq(MessageTable.session_id, sessionID), eq(MessageTable.agent_id, "main")))
        .orderBy(desc(MessageTable.id))
        .limit(1)
        .get()
        .pipe(Effect.orDie)
      return row?.id
    })

    return Service.of({
      list,
      listGlobal,
      listByIDPrefix,
      create,
      fork,
      touch,
      get,
      activate,
      setTitle,
      setTitleIfDefault,
      setArchived,
      setMetadata,
      setAgentModel,
      setPermission,
      setRevert,
      clearRevert,
      setSummary,
      setShare,
      setWorkspace,
      diff,
      // TS1: expose the aggregate beside the windowed message reads.
      counts,
      messages,
      children,
      remove,
      updateMessage,
      removeMessage,
      removePart,
      updatePart,
      getPart,
      updatePartDelta,
      findMessage,
      lastMainMessageID,
    })
  }),
).pipe(Layer.provide(SupervisorRegistryService.defaultLayer))

const cancelBackgroundJobs = Effect.fn("Session.cancelBackgroundJobs")(function* (
  background: BackgroundJob.Interface,
  sessionID: SessionID,
) {
  const jobs = yield* background.list()
  yield* Effect.forEach(
    jobs.filter((job) => {
      if (job.status !== "running") return false
      if (job.id === sessionID) return true
      if (job.metadata?.sessionId === sessionID) return true
      return job.metadata?.parentSessionId === sessionID
    }),
    (job) => background.cancel(job.id),
    { concurrency: "unbounded", discard: true },
  )
})

function listByProject(
  db: Database.Interface["db"],
  input: ListInput & {
    projectID: ProjectV2.ID
    experimentalWorkspaces: boolean
  },
) {
  const conditions = [eq(SessionTable.project_id, input.projectID)]

  if (input.workspaceID) {
    conditions.push(eq(SessionTable.workspace_id, input.workspaceID))
  }
  if (input.path !== undefined) {
    if (input.path) {
      // SX1: exact directory match only. The path-prefix widening (`path LIKE 'P/%'`)
      // came from upstream opencode 9209c04370 (#24849); mimocode-v0.1.11
      // packages/opencode/src/session/session.ts:868-871 keeps the match exact.
      conditions.push(
        input.directory
          ? or(eq(SessionTable.path, input.path), and(isNull(SessionTable.path), eq(SessionTable.directory, input.directory)))!
          : eq(SessionTable.path, input.path),
      )
    }
  } else if (input.directory) {
    conditions.push(eq(SessionTable.directory, input.directory))
  }
  if (input.roots) {
    conditions.push(isNull(SessionTable.parent_id))
  }
  if (input.start) {
    conditions.push(gte(SessionTable.time_updated, input.start))
  }
  if (input.search) {
    conditions.push(like(SessionTable.title, `%${input.search}%`))
  }

  const limit = input.limit ?? 100

  return db
    .select()
    .from(SessionTable)
    .where(and(...conditions))
    .orderBy(desc(SessionTable.time_updated))
    .limit(limit)
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => rows.map(fromRow)),
    )
}

export const node = LayerNode.make({
  service: Service,
  layer: layer,
  deps: [BackgroundJob.node, RuntimeFlags.node, Database.node, EventV2Bridge.node, Scheduler.node],
})

export * as Session from "./session"
