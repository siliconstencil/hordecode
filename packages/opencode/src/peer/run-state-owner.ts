import type { Database } from "@opencode-ai/core/storage"
import { and, eq, gte, inArray, lt, ne, notInArray, sql } from "drizzle-orm"
import { MessageTable, PartTable, SessionTable } from "@opencode-ai/core/session/sql"
import { SupervisorRegistryTable } from "@opencode-ai/supervisor/supervisor.sql"
import { orphanMessage } from "@opencode-ai/supervisor/registry"
import { SessionRunStateTable } from "@/session/run-state.sql"
import { PROTOCOL, STALE_MS, id as selfId } from "./identity"
import { ProcessIdentity } from "@opencode-ai/supervisor/process-identity"
import { PeerInstanceTable } from "./sql"
import { interruptedMetadata } from "@/session/interrupted-metadata"

// opencode 1.19.6 has no owner liveness; there the heartbeat window alone decides.
export const pidAlive = ProcessIdentity.pidAlive

// Owners whose heartbeat row is active, inside the stale window, and whose process
// still exists. An owner with no row at all (a process that predates the feature, or
// that has been swept) is not live.
export function liveInstanceIDs(db: Database.TxOrDb, now = Date.now()): string[] {
  const cutoff = now - STALE_MS
  return db
    .select({ id: PeerInstanceTable.id, pid: PeerInstanceTable.pid })
    .from(PeerInstanceTable)
    .where(and(eq(PeerInstanceTable.state, "active"), gte(PeerInstanceTable.heartbeat_at, cutoff)))
    .all()
    .filter((row) => pidAlive(row.pid))
    .map((row) => row.id)
}

// Remove the rows this process owns from a previous layer (they cannot have a
// live runner) plus every row owned by a dead or missing instance. Rows owned
// by another live instance are untouched. Returns the affected session ids so
// the caller can reset their in-memory status.
export function sweepOwnRunState(db: Database.TxOrDb, selfId: string, now = Date.now()): string[] {
  const mine = db
    .delete(SessionRunStateTable)
    .where(eq(SessionRunStateTable.owner, selfId))
    .returning({ session_id: SessionRunStateTable.session_id })
    .all()

  const live = liveInstanceIDs(db, now)
  const dead = db
    .delete(SessionRunStateTable)
    .where(
      live.length > 0
        ? and(ne(SessionRunStateTable.owner, selfId), notInArray(SessionRunStateTable.owner, live))
        : ne(SessionRunStateTable.owner, selfId),
    )
    .returning({ session_id: SessionRunStateTable.session_id })
    .all()

  // The dead owner's subagents cannot report back; leave no running row behind so a
  // resume does not wait on them. Same row shape as the registry orphan recovery.
  const deadSessions = dead.map((row) => row.session_id)
  if (deadSessions.length > 0) settleOrphanedSupervisors(db, deadSessions, now)
  const swept = [...mine, ...dead].map((row) => row.session_id)
  settleInterruptedParts(db, swept, now)
  settleUnstartedChildMains(db, live.length > 0 ? [selfId, ...live] : [selfId], now)
  return swept
}

export const INTERRUPTED_TEXT = "interrupted (process exited)"
// A hard kill (SIGKILL, crash) cannot stop the shell command the process had started: it runs in its own
// process group and was measured alive 5 s later.
export const INTERRUPTED_SHELL_TEXT = `${INTERRUPTED_TEXT}; the command may still be running`

// Tool parts and assistant messages a dead owner left mid-call. Without this a
// hard-killed run kept a live spinner after restart: the root healed only on the
// next prompt (message-v2 toModelMessages reads pending/running as interrupted, as
// opencode 1.19.6 session/message-v2.ts:367-376 does), a child session never.
// Opencode 1.19.6 and MiMo 0.1.11/0.1.12 keep no durable owner, so they have no
// startup settle; the shape matches cli/run-state-settle.ts (signal exit). A session
// that a live process still marks running is left alone.
export function settleInterruptedParts(db: Database.TxOrDb, sessionIDs: string[], now = Date.now()) {
  const unique = [...new Set(sessionIDs)]
  if (unique.length === 0) return { parts: 0, messages: 0 }
  const stillRunning = new Set(
    db
      .select({ session_id: SessionRunStateTable.session_id })
      .from(SessionRunStateTable)
      .where(inArray(SessionRunStateTable.session_id, unique as never[]))
      .all()
      .map((row) => row.session_id as string),
  )
  return settleTurns(
    db,
    unique.filter((id) => !stillRunning.has(id)),
    now,
    (tool) => (tool === "bash" ? INTERRUPTED_SHELL_TEXT : INTERRUPTED_TEXT),
  )
}

// Ends the unfinished tool parts and assistant messages of `targets`. Shared by the startup sweep above and by the
// signal exit (cli/run-state-settle.ts), so a stopped turn never stays open whichever way the process ended.
export function settleTurns(
  db: Database.TxOrDb,
  targets: string[],
  now: number,
  partText: (tool: string | undefined) => string,
  messageText = INTERRUPTED_TEXT,
) {
  if (targets.length === 0) return { parts: 0, messages: 0 }
  const parts = db
    .select({ id: PartTable.id, data: PartTable.data })
    .from(PartTable)
    .where(
      and(
        inArray(PartTable.session_id, targets as never[]),
        sql`json_extract(${PartTable.data}, '$.type') = 'tool'`,
        sql`json_extract(${PartTable.data}, '$.state.status') in ('pending', 'running')`,
      ),
    )
    .all()
  for (const row of parts) {
    const data = row.data as unknown as {
      tool?: string
      state: { input?: Record<string, unknown>; metadata?: Record<string, unknown>; time?: { start?: number } }
    }
    const state = data.state
    const text = partText(data.tool)
    db.update(PartTable)
      .set({
        data: {
          ...row.data,
          state: {
            status: "error" as const,
            input: state.input ?? {},
            error: text,
            metadata: interruptedMetadata(state.metadata, text),
            time: { start: state.time?.start ?? now, end: now },
          },
        } as typeof PartTable.$inferInsert.data,
        time_updated: now,
      })
      .where(eq(PartTable.id, row.id))
      .run()
  }
  const messages = db
    .select({ id: MessageTable.id, data: MessageTable.data })
    .from(MessageTable)
    .where(
      and(
        inArray(MessageTable.session_id, targets as never[]),
        sql`json_extract(${MessageTable.data}, '$.role') = 'assistant'`,
        sql`json_extract(${MessageTable.data}, '$.time.completed') is null`,
      ),
    )
    .all()
  for (const row of messages) {
    const data = row.data as unknown as { time?: Record<string, unknown>; error?: unknown }
    db.update(MessageTable)
      .set({
        data: {
          ...row.data,
          time: { ...(data.time ?? {}), completed: now },
          error: data.error ?? { name: "MessageAbortedError", data: { message: messageText } },
        } as unknown as typeof MessageTable.$inferInsert.data,
        time_updated: now,
      })
      .where(eq(MessageTable.id, row.id))
      .run()
  }
  return { parts: parts.length, messages: messages.length }
}

// Session create registers a "main" row for every session (session.ts), but a
// child session runs under its own supervisor id (checkpoint-writer-N, explore-1),
// so its "main" row never leaves pending. The registry orphan recovery decides
// liveness by MAX(time_updated) per instance_id, and a root row that later
// processes keep updating holds a dead instance "alive", so such rows stayed
// pending forever. Settle a child's never-started main row once no live
// process marks the session running and it is older than the stale window.
export function settleUnstartedChildMains(db: Database.TxOrDb, liveOwners: string[], now = Date.now()) {
  const busy = db
    .select({ session_id: SessionRunStateTable.session_id })
    .from(SessionRunStateTable)
    .where(inArray(SessionRunStateTable.owner, liveOwners))
    .all()
    .map((row) => row.session_id)
  const rows = db
    .select({ session_id: SupervisorRegistryTable.session_id })
    .from(SupervisorRegistryTable)
    .innerJoin(SessionTable, eq(SessionTable.id, SupervisorRegistryTable.session_id))
    .where(
      and(
        eq(SupervisorRegistryTable.supervisor_id, "main"),
        eq(SupervisorRegistryTable.mode, "main"),
        eq(SupervisorRegistryTable.status, "pending"),
        eq(SupervisorRegistryTable.turn_count, 0),
        lt(SupervisorRegistryTable.time_updated, now - STALE_MS),
        sql`${SessionTable.parent_id} is not null`,
        ...(busy.length > 0 ? [notInArray(SupervisorRegistryTable.session_id, busy as never[])] : []),
      ),
    )
    .all()
  for (const row of rows) {
    db.update(SupervisorRegistryTable)
      .set({ status: "idle", last_outcome: "cancelled", time_updated: now, time_completed: now })
      .where(
        and(
          eq(SupervisorRegistryTable.session_id, row.session_id),
          eq(SupervisorRegistryTable.supervisor_id, "main"),
          eq(SupervisorRegistryTable.status, "pending"),
        ),
      )
      .run()
  }
  return rows.length
}

export function settleOrphanedSupervisors(db: Database.TxOrDb, sessionIDs: string[], now = Date.now()) {
  const rows = db
    .select({
      session_id: SupervisorRegistryTable.session_id,
      supervisor_id: SupervisorRegistryTable.supervisor_id,
      mode: SupervisorRegistryTable.mode,
      agent: SupervisorRegistryTable.agent,
    })
    .from(SupervisorRegistryTable)
    .where(
      and(
        inArray(SupervisorRegistryTable.session_id, sessionIDs as never[]),
        inArray(SupervisorRegistryTable.status, ["pending", "running"]),
      ),
    )
    .all()
  for (const row of rows) {
    db.update(SupervisorRegistryTable)
      .set({ status: "idle", last_outcome: "failure", last_error: orphanMessage(row), time_updated: now, time_completed: now })
      .where(
        and(
          eq(SupervisorRegistryTable.session_id, row.session_id),
          eq(SupervisorRegistryTable.supervisor_id, row.supervisor_id),
        ),
      )
      .run()
  }
  return rows.length
}

// Hordecode-own (peer addressing, D8): remember which instance last ran a session so a peer that knows only the
// session id reaches the live instance. One small upsert per runner start; survives idle. Written only when this
// instance advertises peer-db/1 (peer.enabled true), so nothing is written with peer off.
export function recordPeerSession(db: Database.TxOrDb, sessionID: string, instanceID = selfId, now = Date.now()) {
  db.run(sql`INSERT INTO peer_session (session_id, instance_id, directory, at)
    SELECT id, ${instanceID}, directory, ${now} FROM session WHERE id = ${sessionID}
      AND EXISTS (SELECT 1 FROM peer_instance WHERE id = ${instanceID} AND protocol = ${PROTOCOL})
    ON CONFLICT(session_id) DO UPDATE SET instance_id = excluded.instance_id, directory = excluded.directory, at = excluded.at`)
}

export * as RunStateOwner from "./run-state-owner"
