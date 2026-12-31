import { ProcessIdentity } from "./process-identity"
import { Cause, Clock, Effect, Layer, Context, Schedule, Option } from "effect"
import { Database, inArray, eq, and, or, lte, sql, isNull } from "@opencode-ai/core/storage"
import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
import { Database as EffectDatabase } from "@opencode-ai/core/database/database"
import { Bus } from "@opencode-ai/bus"
// Supervisor stuck-scan notices.
import { Notice } from "@opencode-ai/core/notice"
import { Config } from "@opencode-ai/core/config/index"
import { EventV2 } from "@opencode-ai/core/event"
import type { SessionID, MessageID } from "@opencode-ai/core/session/schema"
import { SupervisorRegistryTable, SupervisorStuckEventTable } from "./supervisor.sql"
import { hasLiveWork } from "./stuck-liveness"
import { readStuckEvidence } from "./stuck-evidence"
import { enqueueInboxRow } from "@opencode-ai/inbox/enqueue"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { Supervisor, SupervisorStatus, SupervisorOutcome, ContextMode, Lifecycle, SpawnMode, ToolWhitelist } from "./schema"
import { SupervisorRegistered, SupervisorStatusChanged, SupervisorStuck, RegisteredDurable, UpdatedDurable, AgentLineageAdmissionV1, AdmittedDurable, InboxArrived } from "./events"
import { TuiEvent } from "@opencode-ai/cli/cmd/tui/event"
import { Log } from "@opencode-ai/core/util"
import { SYSTEM_SPAWNED_AGENT_TYPES } from "@opencode-ai/agent/config"
import { sessionPromptRef } from "@opencode-ai/inbox/inbox-ref"
import { isInterrupted } from "@opencode-ai/inbox/interrupt-latch"
import { InstanceRef } from "@opencode-ai/core/effect/instance-ref"
import * as InstanceState from "@opencode-ai/core/effect/instance-state"

const log = Log.create({ service: "supervisor.registry" })

const STUCK_THRESHOLD_MS = 5 * 60 * 1000 // 5 minutes
// Checkpoint-writer has its own 10 minute timeout plus a 10s forced-cancel timer
// (core session checkpoint.ts); scan past that deadline so a long first-token wait
// is not recorded as a false stuck row.
const WRITER_STUCK_THRESHOLD_MS = 11 * 60 * 1000
const SCAN_INTERVAL_MS = 60 * 1000 // every 60s
const ACTIVITY_THROTTLE_MS = 30 * 1000
// onFailure/onSuccess hooks for stuck-scan notices.
export const stuckScanLoop = (
  scan: Effect.Effect<void, unknown>,
  intervalMs = SCAN_INTERVAL_MS,
  onFailure?: () => Effect.Effect<void>,
  onSuccess?: () => Effect.Effect<void>,
) =>
  scan.pipe(
    Effect.tap(() => onSuccess?.() ?? Effect.void),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : (onFailure?.() ?? Effect.void).pipe(
            Effect.ignore,
            Effect.andThen(Effect.logWarning(`[supervisor stuck-scan] ${Cause.pretty(cause)}`)),
          ),
    ),
    Effect.repeat(Schedule.fixed(intervalMs)),
    Effect.ignore,
  )

// last_error for a run the restart cut off. The prefix is the stable marker; the rest names the
// existing supervisor tool action that resumes it, with the ids the tool needs (opencode
// tool/supervisor.ts: run/spawn resume a finished subagent by supervisor_id and subagent_type;
// send wakes an idle peer by to_supervisor_id). Nothing resumes automatically.
// Owner liveness from the peer heartbeat table. No row (an owner that predates the
// shared identity, or one already pruned) means dead.
export function ownerAlive(db: { all: (query: ReturnType<typeof sql>) => unknown[] }, instanceID: string, now = Date.now()) {
  // instance_id is "<process owner id>:<layer uuid>"; a bare id (older rows) is its own owner.
  const cut = instanceID.lastIndexOf(":")
  const owner = cut > 0 ? instanceID.slice(0, cut) : instanceID
  let rows: Array<{ pid: number }>
  try {
    rows = db.all(
      sql`SELECT pid FROM peer_instance WHERE id = ${owner} AND state = 'active' AND heartbeat_at >= ${now - ProcessIdentity.STALE_MS}`,
    ) as Array<{ pid: number }>
  } catch {
    // No heartbeat table (a bare test DB; production migrates it): no proof of death, keep the row.
    return true
  }
  return rows.some((row) => ProcessIdentity.pidAlive(row.pid))
}

export const ORPHAN_ERROR_PREFIX = "orphaned: owner process exited"
export function orphanMessage(row: { supervisor_id: string; mode: string; agent: string }) {
  if (row.mode === "subagent")
    return `${ORPHAN_ERROR_PREFIX}. To resume it, call the supervisor tool with action "run" or "spawn", supervisor_id "${row.supervisor_id}" and subagent_type "${row.agent}"; the prompt runs as a new turn in its session.`
  if (row.mode === "peer")
    return `${ORPHAN_ERROR_PREFIX}. To resume it, call the supervisor tool with action "send", to_supervisor_id "${row.supervisor_id}"; the message runs as its next turn.`
  return `${ORPHAN_ERROR_PREFIX}. To continue this session, send a new message in it.`
}

type SupervisorRow = typeof SupervisorRegistryTable.$inferSelect
type Db = Parameters<Parameters<typeof Database.use>[0]>[0]

// Hordecode: a stuck event outlives its cause when the row left `running` on a path that does not go through
// updateStatus (the orphan settle at layer start, older builds). Resolve every open stuck event whose supervisor
// row is no longer pending/running (or is gone); runs once per process with orphan recovery. MiMo 0.1.11/0.1.12
// have no stuck-event table; this applies updateStatus's own rule (resolve when the supervisor leaves running).
export function resolveStaleStuckEvents(db: Db, now: number): number {
  // Read first: the common case has nothing to resolve and must not take the write lock.
  const open = db
    .select({ id: SupervisorStuckEventTable.supervisor_id })
    .from(SupervisorStuckEventTable)
    .where(isNull(SupervisorStuckEventTable.resolved_at))
    .limit(1)
    .all()
  if (open.length === 0) return 0
  const result = db
    .update(SupervisorStuckEventTable)
    .set({ resolved_at: now, time_updated: now })
    .where(
      and(
        isNull(SupervisorStuckEventTable.resolved_at),
        sql.raw(
          `NOT EXISTS (SELECT 1 FROM "supervisor_registry" r WHERE r.session_id = "supervisor_stuck_event".session_id AND r.supervisor_id = "supervisor_stuck_event".supervisor_id AND r.status IN ('pending', 'running'))`,
        ),
      ),
    )
    .run() as unknown as { changes?: number } | undefined
  return result?.changes ?? 0
}

function fromRow(row: SupervisorRow): Supervisor {
  return {
    sessionID: row.session_id,
    supervisorID: row.supervisor_id,
    // OC1: carry the owner key through the service boundary so the spawn-path
    // watchdog announces only rows this registry instance registered.
    instanceID: row.instance_id ?? undefined,
    mode: row.mode,
    parentSupervisorID: row.parent_supervisor_id ?? undefined,
    status: row.status,
    lastOutcome: row.last_outcome ?? undefined,
    lifecycle: row.lifecycle,
    agent: row.agent,
    description: row.description,
    contextMode: row.context_mode,
    contextWatermark: row.context_watermark ?? undefined,
    background: Boolean(row.background),
    tools: row.tools ?? undefined,
    lastTurnTime: row.last_turn_time,
    turnCount: row.turn_count,
    lastActivityTime: (row.last_activity_time as number | null | undefined) ?? undefined,
    lastError: row.last_error ?? undefined,
    time: {
      created: row.time_created,
      updated: row.time_updated,
      completed: row.time_completed ?? undefined,
    },
  }
}

export interface Interface {
  // OC1: identity of this registry instance (the value written to
  // supervisor_registry.instance_id on register/admit). Lets the spawn-path
  // stall watchdog scope its notification to the row's owner process. Optional
  // only so Layer.mock fixtures need not supply it; the real layer always does.
  readonly instanceID?: string
  readonly register: (input: {
    sessionID: SessionID
    supervisorID: string
    mode: SpawnMode
    parentSupervisorID?: string
    agent: string
    description: string
    contextMode: ContextMode
    contextWatermark?: MessageID
    background: boolean
    lifecycle: Lifecycle
    tools?: ToolWhitelist
  }) => Effect.Effect<Supervisor>

  readonly updateStatus: (
    sessionID: SessionID,
    supervisorID: string,
    patch: {
      status: SupervisorStatus
      lastOutcome?: SupervisorOutcome | undefined
      lastError?: string | undefined
      // Resume only: null out last_outcome and last_error (a patch cannot set them to null otherwise).
      clearOutcome?: boolean
    },
  ) => Effect.Effect<void>
  readonly updateTurn: (sessionID: SessionID, supervisorID: string) => Effect.Effect<void>
  readonly touchActivity: (
    sessionID: SessionID,
    supervisorID: string,
    opts?: { force?: boolean },
  ) => Effect.Effect<void>
  readonly updateAgent: (sessionID: SessionID, supervisorID: string, agent: string) => Effect.Effect<void>
  readonly get: (sessionID: SessionID, supervisorID: string) => Effect.Effect<Supervisor | undefined>
  readonly listBySession: (sessionID: SessionID) => Effect.Effect<Supervisor[]>
  readonly listActive: () => Effect.Effect<Supervisor[]>
  readonly listByParent: (sessionID: SessionID, parentSupervisorID: string) => Effect.Effect<Supervisor[]>
  // Peer CHILD sessions of a parent session, joined to their session title.
  // Peers key their registry row by their own child session id, so the parent
  // link lives on the Session row (parent_id) -- not on session_id here.
  readonly listPeerChildren: (
    parentSessionID: SessionID,
    parentSupervisorID: string,
  ) => Effect.Effect<{ supervisor: Supervisor; title: string }[]>
  // Active CHILD sessions of a parent session (subagent or background),
  // joined through Session.parent_id. Subagents key their registry row by
  // their own child session id, so the parent link is Session.parent_id.
  readonly listActiveChildren: (
    parentSessionID: SessionID,
    parentSupervisorID?: string,
  ) => Effect.Effect<Supervisor[]>
  // All CHILD supervisor rows of a parent session, joined through
  // Session.parent_id. No status/mode filter: the cancel cascade needs every
  // child row, including foreground peers.
  readonly listChildren: (
    parentSessionID: SessionID,
    parentSupervisorID?: string,
  ) => Effect.Effect<Supervisor[]>
  readonly renderForAgent: (sessionID: SessionID) => Effect.Effect<string>
  readonly agentTypeFor: (sessionID: SessionID, supervisorID: string) => Effect.Effect<string>
  readonly isSystemSpawned: (sessionID: SessionID, supervisorID: string) => Effect.Effect<boolean>
  readonly servesCheckpoint: (sessionID: SessionID, supervisorID: string | undefined) => Effect.Effect<boolean>
  readonly allocateSupervisorID: (sessionID: SessionID, agentType: string) => Effect.Effect<string, Error>
  readonly findSupervisor: (
    callerSessionID: SessionID,
    supervisorID: string,
  ) => Effect.Effect<{ supervisor: Supervisor; sessionID: SessionID }, Error>
  readonly admit: (input: { sessionID: SessionID; peerSupervisorID: string; proof: string; description?: string; agent?: string }) => Effect.Effect<Supervisor, Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SupervisorRegistryService") {}

export const layer: Layer.Layer<Service, never, Bus.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const bus = yield* Bus.Service
    const maybeEvents = yield* Effect.serviceOption(EventV2.Service)
    // The EventV2 commit hook runs inside the Effect-client transaction that appends the
    // event. A legacy write there waits on its own transaction (gate deadline, 10 s) and
    // then on the lock it holds (busy handler, 5 s), so the event commit retries without
    // end. Inside the hook the write goes through the transaction's own connection, which
    // keeps the row and the event atomic. MiMo 0.1.12 actor/registry.ts:159,192 has one
    // sync connection and no commit hook.
    const maybeDb = yield* Effect.serviceOption(EffectDatabase.Service)
    const hookWrite = (effectWrite: (db: EffectDatabase.Interface["db"]) => Effect.Effect<unknown, unknown>, legacy: () => unknown) =>
      Option.isSome(maybeDb)
        ? effectWrite(maybeDb.value.db).pipe(Effect.orDie, Effect.asVoid)
        : Effect.sync(() => {
            legacy()
          })
    // Optional notice and config for stuck-scan notes.
    const maybeNotice = yield* Effect.serviceOption(Notice.Service)
    const maybeConfig = yield* Effect.serviceOption(Config.Service)
    const noticesEnabled = Option.isSome(maybeConfig)
      ? maybeConfig.value.get().pipe(
          Effect.map((cfg) => cfg.notices !== false),
          Effect.catchCause(() => Effect.succeed(true)),
        )
      : Effect.succeed(true)
    // A healthy scan reads no config: the first one runs at layer start, outside any instance, and
    // would load and cache the global config before the app asks for it.
    let stuckScanFailed = false
    const noteStuckScan = (kind: "note" | "recovered") =>
      Effect.gen(function* () {
        if (kind === "recovered" && !stuckScanFailed) return
        stuckScanFailed = kind === "note"
        if (Option.isNone(maybeNotice)) return
        const enabled = yield* noticesEnabled
        const emit =
          kind === "note"
            ? maybeNotice.value.note("supervisor.stuck-scan", {
                enabled,
                message: "Supervisor stuck-scan failed; retrying",
              })
            : maybeNotice.value.recovered("supervisor.stuck-scan", {
                enabled,
                message: "Stuck-scan recovered",
              })
        yield* emit.pipe(Effect.ignore)
      })
    // Per layer, prefixed with the process owner id: two registry layers in one
    // process keep separate ownership (stall notices, stuck scans), and orphan
    // recovery reads the prefix to ask the peer heartbeat whether the process lives.
    const instanceID = `${ProcessIdentity.id}:${crypto.randomUUID()}`
    // In-process pre-filter: skips the DB entirely inside the throttle window so a
    // chatty tool does not take the write lock per chunk; the persisted
    // last_activity_time check below stays authoritative across restarts/instances.
    const activityTouchedAt = new Map<string, number>()

    // --- CRUD methods ---

    const register = Effect.fn("SupervisorRegistryService.register")(function* (input: {
      sessionID: SessionID
      supervisorID: string
      mode: SpawnMode
      parentSupervisorID?: string
      agent: string
      description: string
      contextMode: ContextMode
      contextWatermark?: MessageID
      background: boolean
      lifecycle: Lifecycle
      tools?: ToolWhitelist
    }) {
      const now = Date.now()
      const row = {
        session_id: input.sessionID,
        supervisor_id: input.supervisorID,
        mode: input.mode,
        parent_supervisor_id: input.parentSupervisorID ?? null,
        status: "pending" as const,
        last_outcome: null,
        lifecycle: input.lifecycle,
        agent: input.agent,
        description: input.description,
        context_mode: input.contextMode,
        context_watermark: input.contextWatermark ?? null,
        background: input.background,
        tools: input.tools ?? null,
        last_turn_time: now,
        turn_count: 0,
        last_activity_time: null,
        last_error: null,
        instance_id: instanceID,
        time_completed: null,
        time_created: now,
        time_updated: now,
      }
      if (Option.isSome(maybeEvents)) {
        yield* maybeEvents.value.publish(
          RegisteredDurable,
          {
            session_id: input.sessionID,
            supervisor_id: input.supervisorID,
            mode: input.mode,
            lifecycle: input.lifecycle,
            agent: input.agent,
            parent_supervisor_id: input.parentSupervisorID,
          },
          {
            commit: () =>
              hookWrite(
                (db) => db.insert(SupervisorRegistryTable).values(row).run(),
                () => Database.use((db) => db.insert(SupervisorRegistryTable).values(row).run()),
              ),
          },
        )
      } else {
        yield* waitWriterIdle("registry.register")
        yield* Effect.sync(() => Database.use((db) => db.insert(SupervisorRegistryTable).values(row).run()))
      }
      const regPayload = {
        sessionID: input.sessionID,
        supervisorID: input.supervisorID,
        mode: input.mode,
        parentSupervisorID: input.parentSupervisorID,
        description: input.description,
        agent: input.agent,
        background: input.background,
      }
      yield* bus.publish(SupervisorRegistered, regPayload)
      return fromRow(row)
    })

    const updateStatus = Effect.fn("SupervisorRegistryService.updateStatus")(function* (
      sessionID: SessionID,
      supervisorID: string,
      patch: {
        status: SupervisorStatus
        lastOutcome?: SupervisorOutcome | undefined
        lastError?: string | undefined
        clearOutcome?: boolean
      },
    ) {
      const now = Date.now()
      const isTerminal = patch.status === "idle" && patch.lastOutcome !== undefined
      const set: Record<string, unknown> = {
        status: patch.status,
        time_updated: now,
        ...(isTerminal ? { time_completed: now } : {}),
      }
      if (patch.lastOutcome !== undefined) set.last_outcome = patch.lastOutcome
      if (patch.lastError !== undefined) set.last_error = patch.lastError
      else if (patch.lastOutcome !== undefined && patch.lastOutcome !== "failure") set.last_error = null
      if (patch.clearOutcome) {
        set.last_outcome = null
        set.last_error = null
      }
      // The status write is a synchronous legacy write. Run while an Effect-client
      // transaction holds the write lock, it blocks the JS thread in the busy handler,
      // so that transaction cannot finish and the write fails with SQLITE_BUSY (a
      // subagent's first "running" write). Wait for the gate first, like register;
      // outside the commit hook so it never waits on its own transaction. MiMo 0.1.12
      // actor/registry.ts:192 writes directly: one sync connection (storage/db.bun.ts:5).
      yield* waitWriterIdle("registry.updateStatus")
      // Durable event + registry mutation are atomic via EventV2 commit hook.
      // Row values for bus payload are read inside the same commit where possible,
      // but we re-read after for the live Bus payload to reflect actual row.
      if (Option.isSome(maybeEvents)) {
        yield* maybeEvents.value.publish(
          UpdatedDurable,
          {
            session_id: sessionID,
            supervisor_id: supervisorID,
            status: patch.status,
            ...(patch.lastOutcome ? { last_outcome: patch.lastOutcome } : {}),
          },
          {
            commit: () =>
              hookWrite(
                (db) =>
                  db
                    .update(SupervisorRegistryTable)
                    .set(set)
                    .where(
                      and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, supervisorID)),
                    )
                    .run(),
                () =>
                  Database.use((db) =>
                    db
                      .update(SupervisorRegistryTable)
                      .set(set)
                      .where(
                        and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, supervisorID)),
                      )
                      .run(),
                  ),
              ),
          },
        )
      } else {
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(SupervisorRegistryTable)
              .set(set)
              .where(
                and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, supervisorID)),
              )
              .run(),
          ),
        )
      }
      // Re-read so the event payload reflects committed row values (not the
      // sparse patch). Skip publish if the row vanished between UPDATE and
      // SELECT -- a dropped event beats a misleading one.
      const row = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(SupervisorRegistryTable)
            .where(
              and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, supervisorID)),
            )
            .get(),
        ),
      )
      if (!row) return
      const statusPayload = {
        sessionID,
        supervisorID,
        status: row.status,
        ...(row.last_outcome ? { lastOutcome: row.last_outcome } : {}),
        turnCount: row.turn_count,
        lastTurnTime: row.last_turn_time,
        ...(row.last_error ? { error: row.last_error } : {}),
      }
      yield* bus.publish(SupervisorStatusChanged, statusPayload)

      // Resolve durable stuck events when the supervisor leaves running (idle or back to pending/running with fresh activity)
      if (patch.status !== "running") {
        // bus.publish above yields, so a transaction may have opened since the first wait.
        yield* waitWriterIdle("registry.updateStatus.stuck")
        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .update(SupervisorStuckEventTable)
              .set({ resolved_at: now, time_updated: now })
              .where(
                and(
                  eq(SupervisorStuckEventTable.session_id, sessionID),
                  eq(SupervisorStuckEventTable.supervisor_id, supervisorID),
                  isNull(SupervisorStuckEventTable.resolved_at),
                ),
              )
              .run(),
          ),
        ).pipe(
          Effect.ignoreCause({ log: "Warn", message: "[supervisor.registry] stuck-event resolve (updateStatus) failed" }),
        )
      }
    })

    const updateTurn = Effect.fn("SupervisorRegistryService.updateTurn")(function* (sessionID: SessionID, supervisorID: string) {
      for (const key of activityTouchedAt.keys()) if (key.startsWith(`${sessionID}\0`)) activityTouchedAt.delete(key)
      const now = Date.now()
      // Sync legacy write, run once per finished step: wait for an open Effect-client
      // transaction instead of blocking the JS thread in the busy handler. MiMo 0.1.12
      // actor/registry.ts writes directly: one sync connection (storage/db.bun.ts:5).
      yield* waitWriterIdle("registry.updateTurn")
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(SupervisorRegistryTable)
            .set({
              last_turn_time: now,
              last_activity_time: now,
              turn_count: sql`${SupervisorRegistryTable.turn_count} + 1`,
              time_updated: now,
            })
            .where(
              and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, supervisorID)),
            )
            .run(),
        ),
      )
      // Activity resumed -- resolve any stuck event.
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(SupervisorStuckEventTable)
            .set({ resolved_at: now, time_updated: now })
            .where(
              and(
                eq(SupervisorStuckEventTable.session_id, sessionID),
                eq(SupervisorStuckEventTable.supervisor_id, supervisorID),
                isNull(SupervisorStuckEventTable.resolved_at),
              ),
            )
            .run(),
        ),
      ).pipe(
        Effect.ignoreCause({ log: "Warn", message: "[supervisor.registry] stuck-event resolve (updateTurn) failed" }),
      )
    })

    // Intra-turn progress heartbeat: bumps last_activity_time without advancing turn_count/last_turn_time.
    // Callers should invoke this on real progress within a long turn (e.g. tool-call completion) so that
    // a long-but-active turn does not appear stuck. STUCK scan uses COALESCE(last_activity_time, last_turn_time),
    // so this heartbeat alone is sufficient to keep a busy supervisor from being flagged.
    // Also resolves any unresolved stuck event for this supervisor (activity resumed).
    const touchActivity = Effect.fn("SupervisorRegistryService.touchActivity")(function* (
      sessionID: SessionID,
      supervisorID: string,
      opts?: { force?: boolean },
    ) {
      const now = yield* Clock.currentTimeMillis
      const memoKey = `${sessionID}\0${supervisorID}`
      if (!opts?.force) {
        const last = activityTouchedAt.get(memoKey)
        if (last !== undefined && now - last < ACTIVITY_THROTTLE_MS) return
      }
      // After the throttle so throttled calls stay free. transactionAsync yields between
      // its 100 ms busy attempts; the stuck-event resolve below is a blocking sync write.
      yield* waitWriterIdle("registry.touchActivity")
      // Shell progress has no agent id and reports "main"; in a child session that
      // row is a pending placeholder while the running supervisor row owns the work.
      // Throttle against the persisted last_activity_time so the window survives
      // restarts and is shared across instances instead of an in-process map.
      const updated = yield* Effect.promise(() =>
        Database.transactionAsync(
          (db) => {
            const target =
              supervisorID !== "main"
                ? supervisorID
                : (() => {
                    const rows = db
                      .select({ supervisor_id: SupervisorRegistryTable.supervisor_id, status: SupervisorRegistryTable.status })
                      .from(SupervisorRegistryTable)
                      .where(eq(SupervisorRegistryTable.session_id, sessionID))
                      .all()
                    if (rows.find((row) => row.supervisor_id === "main")?.status === "running") return "main"
                    return rows.find((row) => row.supervisor_id !== "main" && row.status === "running")?.supervisor_id ?? "main"
                  })()
            const match = db
              .select({ supervisor_id: SupervisorRegistryTable.supervisor_id })
              .from(SupervisorRegistryTable)
              .where(
                opts?.force
                  ? and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, target))
                  : and(
                      eq(SupervisorRegistryTable.session_id, sessionID),
                      eq(SupervisorRegistryTable.supervisor_id, target),
                      or(
                        isNull(SupervisorRegistryTable.last_activity_time),
                        lte(SupervisorRegistryTable.last_activity_time, now - ACTIVITY_THROTTLE_MS),
                        sql`${SupervisorRegistryTable.last_activity_time} > 0 AND ${SupervisorRegistryTable.last_activity_time} = ${SupervisorRegistryTable.last_turn_time} AND ${SupervisorRegistryTable.last_activity_time} = ${SupervisorRegistryTable.time_updated}`,
                      ),
                    ),
              )
              .get()
            if (!match) return { target, changed: false }
            db.update(SupervisorRegistryTable)
              .set({
                last_activity_time: now,
                time_updated: now,
              })
              .where(
                and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, target)),
              )
              .run()
            return { target, changed: true }
          },
          { label: "supervisor.touchActivity" },
        ),
      )
      activityTouchedAt.set(memoKey, now)
      if (!updated.changed) return
      yield* waitWriterIdle("registry.touchActivity.stuck")
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(SupervisorStuckEventTable)
            .set({ resolved_at: now, time_updated: now })
            .where(
              and(
                eq(SupervisorStuckEventTable.session_id, sessionID),
                eq(SupervisorStuckEventTable.supervisor_id, updated.target),
                isNull(SupervisorStuckEventTable.resolved_at),
              ),
            )
            .run(),
        ),
      ).pipe(
        Effect.ignoreCause({ log: "Warn", message: "[supervisor.registry] stuck-event resolve (touchActivity) failed" }),
      )
    })

    const updateAgent = Effect.fn("SupervisorRegistryService.updateAgent")(function* (
      sessionID: SessionID,
      supervisorID: string,
      agent: string,
    ) {
      yield* waitWriterIdle("registry.updateAgent")
      yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .update(SupervisorRegistryTable)
            .set({ agent, time_updated: Date.now() })
            .where(
              and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, supervisorID)),
            )
            .run(),
        ),
      )
    })

    const get = Effect.fn("SupervisorRegistryService.get")(function* (sessionID: SessionID, supervisorID: string) {
      const row = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(SupervisorRegistryTable)
            .where(
              and(eq(SupervisorRegistryTable.session_id, sessionID), eq(SupervisorRegistryTable.supervisor_id, supervisorID)),
            )
            .get(),
        ),
      )
      return row ? fromRow(row) : undefined
    })

    const listBySession = Effect.fn("SupervisorRegistryService.listBySession")(function* (sessionID: SessionID) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db.select().from(SupervisorRegistryTable).where(eq(SupervisorRegistryTable.session_id, sessionID)).all(),
        ),
      )
      return rows.map(fromRow)
    })

    const listActive = Effect.fn("SupervisorRegistryService.listActive")(function* () {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(SupervisorRegistryTable)
            .where(
              and(
                inArray(SupervisorRegistryTable.status, ["pending", "running"]),
                eq(SupervisorRegistryTable.background, true),
              ),
            )
            .all(),
        ),
      )
      return rows.map(fromRow)
    })

    const listByParent = Effect.fn("SupervisorRegistryService.listByParent")(function* (
      sessionID: SessionID,
      parentSupervisorID: string,
    ) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(SupervisorRegistryTable)
            .where(
              and(
                eq(SupervisorRegistryTable.session_id, sessionID),
                eq(SupervisorRegistryTable.parent_supervisor_id, parentSupervisorID),
              ),
            )
            .all(),
        ),
      )
      return rows.map(fromRow)
    })

    // Peer CHILD sessions of a parent session, joined to their session title.
    // Peers key their registry row by their own child session id, so the parent
    // link lives on the Session row (parent_id) -- not on session_id here. The
    // reliable parent link is the Session row's parent_id. Join on it so a
    // caller with no Session.Service (e.g. the LLM layer building the
    // orchestrator's fleet roster) can still enumerate its peer children, and
    // carry the child's title along since that is the routing signal.
    // Ported from the upstream reference implementation's registry.ts:345.
    const listPeerChildren = Effect.fn("SupervisorRegistryService.listPeerChildren")(function* (
      parentSessionID: SessionID,
      parentSupervisorID: string,
    ) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select({ supervisor: SupervisorRegistryTable, title: SessionTable.title })
            .from(SupervisorRegistryTable)
            .innerJoin(SessionTable, eq(SessionTable.id, SupervisorRegistryTable.session_id))
            .where(
              and(
                eq(SessionTable.parent_id, parentSessionID),
                eq(SupervisorRegistryTable.mode, "peer"),
                eq(SupervisorRegistryTable.parent_supervisor_id, parentSupervisorID),
              ),
            )
            .all(),
        ),
      )
      return rows.map((row) => ({ supervisor: fromRow(row.supervisor), title: row.title }))
    })

    // Active CHILD sessions of a parent session. renderForAgent mirrors MiMo
    // 0.1.12 actor/registry.ts:368 and its checkpoint caller at
    // session/checkpoint.ts:1646. MiMo actors share the parent session;
    // Hordecode subagent rows are keyed by the CHILD session id, so the parent
    // link is the Session row's parent_id -- this join is the child-session key
    // difference.
    const listActiveChildren = Effect.fn("SupervisorRegistryService.listActiveChildren")(function* (
      parentSessionID: SessionID,
      parentSupervisorID?: string,
    ) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select({ supervisor: SupervisorRegistryTable })
            .from(SupervisorRegistryTable)
            .innerJoin(SessionTable, eq(SessionTable.id, SupervisorRegistryTable.session_id))
            .where(
              and(
                eq(SessionTable.parent_id, parentSessionID),
                inArray(SupervisorRegistryTable.status, ["pending", "running"]),
                or(
                  eq(SupervisorRegistryTable.mode, "subagent"),
                  eq(SupervisorRegistryTable.background, true),
                ),
                parentSupervisorID ? eq(SupervisorRegistryTable.parent_supervisor_id, parentSupervisorID) : undefined,
              ),
            )
            .all(),
        ),
      )
      return rows.map((row) => fromRow(row.supervisor))
    })

    const listChildren = Effect.fn("SupervisorRegistryService.listChildren")(function* (
      parentSessionID: SessionID,
      parentSupervisorID?: string,
    ) {
      const rows = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select({ supervisor: SupervisorRegistryTable })
            .from(SupervisorRegistryTable)
            .innerJoin(SessionTable, eq(SessionTable.id, SupervisorRegistryTable.session_id))
            .where(
              and(
                eq(SessionTable.parent_id, parentSessionID),
                parentSupervisorID ? eq(SupervisorRegistryTable.parent_supervisor_id, parentSupervisorID) : undefined,
              ),
            )
            .all(),
        ),
      )
      return rows.map((row) => fromRow(row.supervisor))
    })

    const renderForAgent = Effect.fn("SupervisorRegistryService.renderForAgent")(function* (sessionID: SessionID) {
      const supervisors = yield* listActiveChildren(sessionID)
      const active = supervisors.filter(
        (supervisor: Supervisor) => supervisor.background && !SYSTEM_SPAWNED_AGENT_TYPES.has(supervisor.agent),
      )
      if (active.length === 0) return ""

      const lines: string[] = []
      lines.push("## Active Supervisors")
      lines.push("")
      lines.push(`You have ${active.length} background supervisor(s) registered. Interact via the \`supervisor\` tool.`)
      lines.push("")
      const now = Date.now()
      for (const supervisor of active) {
        const lastActive = supervisor.lastActivityTime ?? supervisor.lastTurnTime
        const idleMs = now - lastActive
        const idle = idleMs < 60_000 ? `${Math.floor(idleMs / 1000)}s` : `${Math.floor(idleMs / 60_000)}m`
        lines.push(`- supervisor_id: ${supervisor.supervisorID} (${supervisor.status}, last activity ${idle} ago)`)
        lines.push(`  description: ${supervisor.description}`)
        lines.push(`  agent: ${supervisor.agent}`)
      }
      return lines.join("\n")
    })

    const agentTypeFor = Effect.fn("SupervisorRegistryService.agentTypeFor")(function* (
      sessionID: SessionID,
      supervisorID: string,
    ) {
      if (supervisorID === "main") return "main"
      const supervisor = yield* get(sessionID, supervisorID)
      return supervisor?.agent ?? "main"
    })

    const isSystemSpawned = Effect.fn("SupervisorRegistryService.isSystemSpawned")(function* (
      sessionID: SessionID,
      supervisorID: string,
    ) {
      if (supervisorID === "main") return false
      const supervisor = yield* get(sessionID, supervisorID)
      if (!supervisor) return false
      return SYSTEM_SPAWNED_AGENT_TYPES.has(supervisor.agent)
    })

    // Whether this supervisor's context is maintained by the session checkpoint
    // flow. Checkpoint serves main + peer only; subagents use per-supervisor
    // compaction, and system-spawned agents (checkpoint-writer/dream/distill)
    // maintain nothing. Single source of truth for both the memory-instructions
    // gate and the checkpoint self-trigger gate (SessionPrune.fireCheckpoints).
    // Two orthogonal exclusions kept explicit (agent TYPE vs MODE) so a future
    // system agent spawned as mode:"peer" can't silently slip back in.
    // Determines whether a given supervisor handles checkpoint gating.
    const servesCheckpoint = Effect.fn("SupervisorRegistryService.servesCheckpoint")(function* (
      sessionID: SessionID,
      supervisorID: string | undefined,
    ) {
      // No supervisorID (or literal "main") -> main runLoop. Fail open: main and
      // peer must never silently lose checkpoints / memory instructions. "main"
      // has no registry row, so short-circuit before the read.
      if (!supervisorID || supervisorID === "main") return true
      // Single read, two orthogonal exclusions derived from it: agent TYPE
      // (system-spawned) and agent MODE (subagent). Unregistered/race -> fail open.
      const supervisor = yield* get(sessionID, supervisorID)
      if (!supervisor) return true
      if (SYSTEM_SPAWNED_AGENT_TYPES.has(supervisor.agent)) return false
      return supervisor.mode !== "subagent"
    })

    const validateLineage = (sessionID: SessionID, peerSupervisorID: string, proof: string): boolean => {
      return proof === `proof:${sessionID}:${peerSupervisorID}`
    }

    const admit = Effect.fn("SupervisorRegistryService.admit")(function* (input: {
      sessionID: SessionID
      peerSupervisorID: string
      proof: string
      description?: string
      agent?: string
    }) {
      if (!validateLineage(input.sessionID, input.peerSupervisorID, input.proof)) {
        return yield* Effect.fail(new Error(`lineage proof invalid for ${input.peerSupervisorID}`))
      }
      const existing = yield* get(input.sessionID, input.peerSupervisorID)
      if (existing) return existing
      const now = Date.now()
      const row = {
        session_id: input.sessionID,
        supervisor_id: input.peerSupervisorID,
        mode: "peer" as const,
        parent_supervisor_id: null,
        status: "pending" as const,
        last_outcome: null,
        lifecycle: "ephemeral" as const,
        agent: input.agent ?? "main",
        description: input.description ?? `peer ${input.peerSupervisorID}`,
        context_mode: "none" as const,
        context_watermark: null,
        background: true,
        tools: null,
        last_turn_time: now,
        turn_count: 0,
        last_activity_time: null,
        last_error: null,
        instance_id: instanceID,
        time_completed: null,
        time_created: now,
        time_updated: now,
      }
      if (Option.isSome(maybeEvents)) {
        yield* maybeEvents.value.publish(
          AdmittedDurable,
          { session_id: input.sessionID, supervisor_id: input.peerSupervisorID, peer_supervisor_id: input.peerSupervisorID, proof: input.proof },
          {
            commit: () =>
              hookWrite(
                (db) => db.insert(SupervisorRegistryTable).values(row).run(),
                () => Database.use((db) => db.insert(SupervisorRegistryTable).values(row).run()),
              ),
          },
        )
      } else {
        yield* waitWriterIdle("registry.admit")
        yield* Effect.sync(() => Database.use((db) => db.insert(SupervisorRegistryTable).values(row).run()))
      }
      yield* bus.publish(AgentLineageAdmissionV1, { sessionID: input.sessionID, supervisorID: input.peerSupervisorID, peerSupervisorID: input.peerSupervisorID, proof: input.proof }).pipe(
        Effect.tapError((e) => Effect.logWarning(`[supervisor.registry] lineage-admission publish failed: ${e}`)),
        Effect.ignore,
      )
      return fromRow(row)
    })

    // Helper: collect full lineage session IDs by walking UP to root ancestor
    // then DOWN to all descendants. This yields the complete shared-ancestor
    // set so sibling branches share the same ID namespace.
    // perf micro-optimization: BFS uses index pointer (no shift) to avoid O(n) dequeue on deep lineages.
    const collectLineageIds = (db: Db, start: SessionID): SessionID[] => {
      let root: SessionID = start
      for (let i = 0; i < 64; i++) {
        const row = db
          .select({ parent_id: SessionTable.parent_id })
          .from(SessionTable)
          .where(eq(SessionTable.id, root))
          .get() as { parent_id: SessionID | null } | undefined
        if (!row?.parent_id) break
        root = row.parent_id
      }
      const ids: SessionID[] = [root]
      const queue: SessionID[] = [root]
      for (let q = 0; q < queue.length; q++) {
        const current = queue[q]!
        const children = db
          .select({ id: SessionTable.id })
          .from(SessionTable)
          .where(eq(SessionTable.parent_id, current))
          .all()
        for (const child of children) {
          ids.push(child.id as SessionID)
          queue.push(child.id as SessionID)
        }
      }
      return ids
    }

    // Id scope for allocation: every session of the caller's project, so an id such as
    // "general-1" is unique per project rather than per root tree (F-008). The lineage
    // is the fallback when the caller's session row is not found.
    const allocationScope = (db: Db, sessionID: SessionID) => {
      const project = db
        .select({ project_id: SessionTable.project_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
      if (!project) return collectLineageIds(db, sessionID)
      return db
        .select({ id: SessionTable.id })
        .from(SessionTable)
        .where(eq(SessionTable.project_id, project.project_id))
    }

    const allocateSupervisorID = Effect.fn("SupervisorRegistryService.allocateSupervisorID")(function* (
      sessionID: SessionID,
      agentType: string,
    ) {
      // Candidate #3: race-safe retry loop (up to 8 attempts). Two parallel
      // spawns can compute the same max+1 before either INSERT lands (PK is
      // per-session, so both INSERTs succeed under different session_id with
      // the same bare supervisor_id, later surfacing as ambiguous). Each
      // attempt re-scans the project; if the first register landed between
      // iterations the second attempt sees it and bumps to N+1.
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidate: string | null = yield* Effect.sync(() =>
          Database.use((db): string | null => {
            const ids = allocationScope(db, sessionID)
            const rows = db
              .select({ supervisor_id: SupervisorRegistryTable.supervisor_id })
              .from(SupervisorRegistryTable)
              .where(and(inArray(SupervisorRegistryTable.session_id, ids), eq(SupervisorRegistryTable.agent, agentType)))
              .all() as { supervisor_id: string }[]
            const prefix = `${agentType}-`
            let max = 0
            for (const row of rows) {
              if (row.supervisor_id.startsWith(prefix)) {
                const n = parseInt(row.supervisor_id.slice(prefix.length), 10)
                if (Number.isFinite(n) && n > max) max = n
              }
            }
            const cand = `${agentType}-${max + 1}`
            // perf micro-optimization: reuse ids from same lineage scan (same DB snapshot, no intervening write).
            const exists = db
              .select({ supervisor_id: SupervisorRegistryTable.supervisor_id })
              .from(SupervisorRegistryTable)
              .where(
                and(inArray(SupervisorRegistryTable.session_id, ids), eq(SupervisorRegistryTable.supervisor_id, cand)),
              )
              .get() as { supervisor_id: string } | undefined
            if (exists) return null
            return cand
          }),
        )
        if (candidate !== null) return candidate
      }
      return yield* Effect.fail(new Error(`allocateSupervisorID: exhausted retries for ${agentType} in project of ${sessionID}`))
    })

    // Mandatory guard for Bug#1: if a bare supervisorID resolves to >1 row across
    // the caller's lineage, return a typed error instead of silently returning
    // the first match. Also validates the resolved row's (sessionID, ID) pair.
    const findSupervisor = Effect.fn("SupervisorRegistryService.findSupervisor")(function* (
      callerSessionID: SessionID,
      supervisorID: string,
    ) {
      if (!supervisorID || typeof supervisorID !== "string") {
        return yield* Effect.fail(new Error(`invalid supervisorID: ${String(supervisorID)}`))
      }
      const result = yield* Effect.sync(() =>
        Database.use((db) => {
          const ids = collectLineageIds(db, callerSessionID)
          const rows = db
            .select()
            .from(SupervisorRegistryTable)
            .where(and(inArray(SupervisorRegistryTable.session_id, ids), eq(SupervisorRegistryTable.supervisor_id, supervisorID)))
            .all()
          return { ids, rows }
        }),
      )
      if (result.rows.length === 0) {
        return yield* Effect.fail(new Error(`supervisor not found: "${supervisorID}" in lineage of ${callerSessionID}`))
      }
      if (result.rows.length > 1) {
        const sessions = result.rows.map((r) => r.session_id).join(", ")
        return yield* Effect.fail(
          new Error(
            `ambiguous supervisorID "${supervisorID}": resolves to ${result.rows.length} rows across lineage of ${callerSessionID} (sessions: ${sessions}); caller must disambiguate`,
          ),
        )
      }
      const row = result.rows[0] as SupervisorRow
      // Validate resolved row's (sessionID, ID) is within the caller's lineage (already ensured by query) and matches requested ID
      if (row.supervisor_id !== supervisorID) {
        return yield* Effect.fail(new Error(`supervisorID mismatch: expected "${supervisorID}", got "${row.supervisor_id}"`))
      }
      return { supervisor: fromRow(row), sessionID: row.session_id as SessionID }
    })

    // --- Orphan Recovery (liveness-gated) ---
    // MiMo 0.1.11/0.1.12 actor/registry.ts:455-474 settles every pending/running row
    // of another instance. Hordecode shares one data home between live processes, so
    // an owner is alive only when its peer_instance heartbeat row is active, inside
    // the stale window, and its pid exists (same test as peer/run-state-owner.ts).
    // The earlier MAX(time_updated) per instance_id test held a dead instance alive
    // while later processes kept updating a row it had created.
    // NULL/empty instance_id rows are always orphaned (legacy, no owner).
    // Writes below are legacy sync writes: wait for an open Effect transaction first (inbox drain-gate test
    // regressed when 1252070b3b made this block write on every start).
    yield* waitWriterIdle("supervisor.orphan-recovery")
    yield* Effect.sync(() =>
      Database.use((db) => {
        const now = Date.now()

        // Distinct other instance_ids with pending/running rows (exclude own, NULL, empty).
        const rawOtherRows: { instance_id: string | null }[] = db
          .select({ instance_id: SupervisorRegistryTable.instance_id })
          .from(SupervisorRegistryTable)
          .where(sql`status IN ('pending', 'running') AND instance_id IS NOT NULL AND instance_id != '' AND instance_id != ${instanceID}`)
          .all()
        const distinctOtherIds: string[] = [...new Set(rawOtherRows.map((r) => r.instance_id).filter((v): v is string => typeof v === "string" && v.length > 0))]

        const aliveIds: string[] = []
        const deadIds: string[] = []
        for (const otherId of distinctOtherIds) {
          if (ownerAlive(db, otherId, now)) aliveIds.push(otherId)
          else deadIds.push(otherId)
        }

        // Marks the matching pending/running rows idle with a per-row message (orphanMessage).
        const orphan = (where: ReturnType<typeof and>) => {
          const rows = db
            .select({
              session_id: SupervisorRegistryTable.session_id,
              supervisor_id: SupervisorRegistryTable.supervisor_id,
              mode: SupervisorRegistryTable.mode,
              agent: SupervisorRegistryTable.agent,
            })
            .from(SupervisorRegistryTable)
            .where(where)
            .all()
          for (const row of rows) {
            db.update(SupervisorRegistryTable)
              .set({ status: "idle", last_outcome: "failure", last_error: orphanMessage(row), time_updated: now, time_completed: now })
              .where(and(eq(SupervisorRegistryTable.session_id, row.session_id), eq(SupervisorRegistryTable.supervisor_id, row.supervisor_id)))
              .run()
          }
          return rows.length
        }

        let orphanedDead = 0
        let orphanedLegacy = 0

        // Orphan dead instances (pending/running rows for each dead instance_id).
        for (const deadId of deadIds) {
          orphanedDead += orphan(and(sql`status IN ('pending', 'running')`, eq(SupervisorRegistryTable.instance_id, deadId)))
        }

        // Always orphan legacy rows (NULL or empty instance_id) that are pending/running.
        orphanedLegacy = orphan(sql`status IN ('pending', 'running') AND (instance_id IS NULL OR instance_id = '')`)

        const staleStuck = resolveStaleStuckEvents(db, now)

        log.info("orphan recovery complete", {
          staleStuckResolved: staleStuck || undefined,
          instanceID,
          aliveIds: aliveIds.length > 0 ? aliveIds : undefined,
          deadIds: deadIds.length > 0 ? deadIds : undefined,
          orphanedDead,
          orphanedLegacy,
          skippedAlive: aliveIds.length,
        })
      }),
    )

    // --- Stuck Detection (activity-aware, Candidate #2) ---
    // Uses COALESCE(last_activity_time, last_turn_time) so a long turn that
    // keeps making progress (touchActivity bumps last_activity_time) does not
    // false-positive as stuck. last_activity_time is the freshest signal;
    // last_turn_time is the fallback for rows that have never had activity.
    // STUCK_THRESHOLD_MS stays at 5min; progress-based freshness fixes the
    // mechanism instead of widening the window.
    // OC1 revision: the direct-insert path (Leg 3) wakes the receiver itself,
    // mirroring Inbox.send (packages/inbox/src/inbox.ts:148-166): a user cancel
    // wins, the loop is forked, and there is no out-of-turn drain -- the loop
    // drains in runLoop. This scan fiber is detached from the layer-build ALS
    // context, so resolve the instance the way InstanceState.context does
    // (InstanceRef -> ALS -> cwd) before starting it.
    const wakeStuckReceiver = (receiverSessionID: SessionID, receiverSupervisorID: string) =>
      Effect.gen(function* () {
        const prompt = sessionPromptRef.current
        if (!prompt) return
        if (isInterrupted(receiverSessionID)) return
        const instance = yield* InstanceState.context
        yield* prompt.loop({ sessionID: receiverSessionID, agentID: receiverSupervisorID }).pipe(
          Effect.provideService(InstanceRef, instance),
          Effect.catchCause((cause) => Effect.logWarning(`[supervisor.registry] stuck wake failed: ${cause}`)),
          Effect.forkDetach,
        )
      })

    const scanStuck = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const cutoff = now - STUCK_THRESHOLD_MS
      const writerCutoff = now - WRITER_STUCK_THRESHOLD_MS
      const stuck = yield* Effect.sync(() =>
        Database.use((db) =>
          db
            .select()
            .from(SupervisorRegistryTable)
            .where(
              and(
                eq(SupervisorRegistryTable.status, "running"),
                sql`COALESCE(${SupervisorRegistryTable.last_activity_time}, ${SupervisorRegistryTable.last_turn_time}) <= CASE WHEN ${SupervisorRegistryTable.agent} = 'checkpoint-writer' THEN ${writerCutoff} ELSE ${cutoff} END`,
              ),
            )
            .all(),
        ),
      )
      for (const row of stuck) {
        const entry = fromRow(row)
        // Departure from MiMo 0.1.12 actor/registry.ts scanStuck (activity time only): a running
        // tool call, a running model response or a wait on live children is live work, not silence.
        const live = yield* Effect.sync(() => readStuckEvidence({ sessionID: row.session_id, instanceID, owned: row.instance_id === instanceID, now, cutoff })).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        )
        if (live && hasLiveWork(live)) continue
        const effectiveLastActivity = entry.lastActivityTime ?? entry.lastTurnTime
        const stuckDuration = now - effectiveLastActivity
        const stuckPayload = {
          sessionID: entry.sessionID as SessionID,
          supervisorID: entry.supervisorID,
          description: entry.description,
          lastTurnTime: entry.lastTurnTime,
          stuckDuration,
        }

        // Leg 1: durable record (deduped: skip if unresolved row already exists for this supervisor).
        // Wait before the dedupe read so the read and the insert run in one stretch.
        yield* waitWriterIdle("registry.scanStuck")
        const existing = yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .select({ id: SupervisorStuckEventTable.id })
              .from(SupervisorStuckEventTable)
              .where(
                and(
                  eq(SupervisorStuckEventTable.session_id, entry.sessionID as SessionID),
                  eq(SupervisorStuckEventTable.supervisor_id, entry.supervisorID),
                  isNull(SupervisorStuckEventTable.resolved_at),
                ),
              )
              .get(),
          ),
        ).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (existing) continue

        yield* Effect.sync(() =>
          Database.use((db) =>
            db
              .insert(SupervisorStuckEventTable)
              .values({
                id: crypto.randomUUID(),
                session_id: entry.sessionID as SessionID,
                supervisor_id: entry.supervisorID,
                description: entry.description,
                detected_at: now,
                last_turn_time: entry.lastTurnTime,
                stuck_duration: stuckDuration,
                resolved_at: null,
                time_created: now,
                time_updated: now,
              })
              .run(),
          ),
        ).pipe(
          Effect.ignoreCause({ log: "Warn", message: "[supervisor.registry] stuck-event insert failed" }),
        )

        if (SYSTEM_SPAWNED_AGENT_TYPES.has(entry.agent)) continue

        const parentSessionID = yield* Effect.sync(() =>
          Database.use((db) =>
            db.select({ parent_id: SessionTable.parent_id }).from(SessionTable).where(eq(SessionTable.id, entry.sessionID as SessionID)).get(),
          ),
        ).pipe(
          Effect.map((row) => row?.parent_id as SessionID | undefined),
          Effect.catch(() => Effect.succeed(undefined)),
        )
        const ownerSessionID = parentSessionID ?? (entry.sessionID as SessionID)

        yield* bus.publish(SupervisorStuck, stuckPayload)

        // Leg 2: TUI-visible signal scoped to the owning session
        const mins = Math.max(1, Math.floor(stuckDuration / 60_000))
        yield* bus
          .publish(TuiEvent.ToastShow, {
            sessionID: ownerSessionID,
            message: `Supervisor "${entry.description}" (${entry.supervisorID}) stuck -- no activity for ${mins}m`,
            variant: "warning",
            duration: 8000,
          })
          .pipe(
            Effect.tapError((e) => Effect.logWarning(`[supervisor.registry] stuck toast publish failed: ${e}`)),
            Effect.ignore,
          )

        // Leg 3: model-visible signal -- inbox to the parent supervisor, deduped.
        // Root sessions have no parent, so they get no inbox row; Leg 1
        // (stuck event) and Leg 2 (toast) already recorded it.
        if (parentSessionID) {
          const receiverSupervisorID = entry.parentSupervisorID ?? "main"
          const inboxText = `Supervisor "${entry.description}" (supervisor_id: ${entry.supervisorID}) has not reported activity in ${mins} minute(s) (last activity ${new Date(effectiveLastActivity).toISOString()}, stuck ${mins}m). Still registered as ${entry.status}. Consider checking its status with supervisor status (compat: supervisor status ${entry.supervisorID}.`
          // MiMo v0.1.11 packages/opencode/src/inbox/inbox.ts:145-155: the
          // receiver row must exist; send and this scan share one enqueue path.
          yield* enqueueInboxRow((sessionID, supervisorID) => get(sessionID, supervisorID), {
            receiverSessionID: parentSessionID,
            receiverSupervisorID,
            senderSessionID: entry.sessionID as SessionID,
            senderSupervisorID: entry.supervisorID,
            type: "supervisor.stuck",
            content: inboxText,
          }).pipe(
            Effect.tap(({ inboxID }) =>
              wakeStuckReceiver(parentSessionID, receiverSupervisorID).pipe(
                Effect.tap(() =>
                  bus
                    .publish(InboxArrived, {
                      receiverSessionID: parentSessionID,
                      receiverSupervisorID,
                      senderSessionID: entry.sessionID as SessionID,
                      senderSupervisorID: entry.supervisorID,
                      inboxID,
                      type: "supervisor.stuck",
                    })
                    .pipe(
                      Effect.tapError((e) => Effect.logWarning(`[supervisor.registry] stuck inbox-arrived publish failed: ${e}`)),
                      Effect.ignore,
                    ),
                ),
              ),
            ),
            Effect.catchTag("InboxReceiverNotFound", (e) =>
              Effect.logWarning(`[supervisor.registry] stuck inbox receiver not found: ${e.receiverSessionID}/${e.receiverSupervisorID}`),
            ),
          )
        }
      }
    })

    // Fork stuck detection fiber in the layer scope
    // Wire stuck-scan failure/recovery notes.
    yield* stuckScanLoop(
      scanStuck,
      SCAN_INTERVAL_MS,
      () => noteStuckScan("note"),
      () => noteStuckScan("recovered"),
    ).pipe(Effect.forkScoped)

    return Service.of({
      instanceID,
      register,
      updateStatus,
      updateTurn,
      touchActivity,
      updateAgent,
      get,
      listBySession,
      listActive,
      listByParent,
      listPeerChildren,
      listActiveChildren,
      listChildren,
      renderForAgent,
      agentTypeFor,
      isSystemSpawned,
      servesCheckpoint,
      allocateSupervisorID,
      findSupervisor,
      admit,
    })
  }),
)

export const defaultLayer = layer.pipe(Layer.provide(Bus.layer))

export * as SupervisorRegistryService from "./registry"
