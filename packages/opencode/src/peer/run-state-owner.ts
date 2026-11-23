import type { Database } from "@opencode-ai/core/storage"
import { and, eq, gte, ne, notInArray } from "drizzle-orm"
import { SessionRunStateTable } from "@/session/run-state.sql"
import { STALE_MS } from "./identity"
import { PeerInstanceTable } from "./sql"

// Owners whose heartbeat row is active and inside the stale window. An owner
// with no row at all (a process that predates the feature, or that has been
// swept) is not live.
export function liveInstanceIDs(db: Database.TxOrDb, now = Date.now()): string[] {
  const cutoff = now - STALE_MS
  return db
    .select({ id: PeerInstanceTable.id })
    .from(PeerInstanceTable)
    .where(and(eq(PeerInstanceTable.state, "active"), gte(PeerInstanceTable.heartbeat_at, cutoff)))
    .all()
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

  return [...mine, ...dead].map((row) => row.session_id)
}

export * as RunStateOwner from "./run-state-owner"
