// Shared interrupted-run settle for the run signal exit and serve shutdown.
// Without a session ID it settles
// only sessions owned by this process, never those of another live horde process.
import { Database, and, eq, inArray, isNull } from "@opencode-ai/core/storage"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { SessionRunStateTable } from "../session/run-state.sql"
import { settleTurns } from "../peer/run-state-owner"
import { STOPPED_TEXT } from "../session/stop-reason"
import { SupervisorRegistryTable, SupervisorStuckEventTable } from "@opencode-ai/supervisor/supervisor.sql"

type SettleInput =
  | { sessionID: SessionID; busyTimeoutMs: number }
  | { sessionID?: undefined; owner: string; supervisorInstanceID?: string; busyTimeoutMs: number }

export function settleInterruptedRunState(input: SettleInput) {
  const now = Date.now()
  try {
    Database.Client().$client.run(`PRAGMA busy_timeout = ${input.busyTimeoutMs}`)
  } catch {}
  try {
    Database.use((db) => {
      let sessionIDs: SessionID[]
      if (input.sessionID !== undefined) {
        sessionIDs = [input.sessionID]
      } else {
        const owner = input.owner
        const supervisorInstanceID = input.supervisorInstanceID
        sessionIDs = [
          ...new Set([
            ...db
              .select({ session_id: SessionRunStateTable.session_id })
              .from(SessionRunStateTable)
              .where(and(eq(SessionRunStateTable.status, "running"), eq(SessionRunStateTable.owner, owner)))
              .all()
              .map((row) => row.session_id as SessionID),
            ...(supervisorInstanceID
              ? db
                  .select({ session_id: SupervisorRegistryTable.session_id })
                  .from(SupervisorRegistryTable)
                  .where(
                    and(
                      inArray(SupervisorRegistryTable.status, ["pending", "running"]),
                      eq(SupervisorRegistryTable.instance_id, supervisorInstanceID),
                    ),
                  )
                  .all()
                  .map((row) => row.session_id as SessionID)
              : []),
          ]),
        ]
      }
      const scopedOwner = input.sessionID === undefined ? input.owner : undefined
      const scopedSupervisor = input.sessionID === undefined ? input.supervisorInstanceID : undefined
      settleTurns(db, sessionIDs, now, () => "Tool execution aborted", STOPPED_TEXT)
      for (const sid of sessionIDs) {
        db.update(SessionRunStateTable)
          .set({ status: "idle", time_updated: now })
          .where(
            scopedOwner === undefined
              ? eq(SessionRunStateTable.session_id, sid)
              : and(eq(SessionRunStateTable.session_id, sid), eq(SessionRunStateTable.owner, scopedOwner)),
          )
          .run()
        if (scopedOwner === undefined || scopedSupervisor !== undefined) {
          db.update(SupervisorRegistryTable)
            .set({
              status: "idle",
              last_outcome: "cancelled",
              last_error: null,
              time_completed: now,
              time_updated: now,
            })
            .where(
              and(
                eq(SupervisorRegistryTable.session_id, sid),
                inArray(SupervisorRegistryTable.status, ["pending", "running"]),
                ...(scopedSupervisor === undefined
                  ? []
                  : [eq(SupervisorRegistryTable.instance_id, scopedSupervisor)]),
              ),
            )
            .run()
        }
        db.update(SupervisorStuckEventTable)
          .set({ resolved_at: now, time_updated: now })
          .where(
            and(
              eq(SupervisorStuckEventTable.session_id, sid),
              isNull(SupervisorStuckEventTable.resolved_at),
            ),
          )
          .run()
      }
    })
  } catch {}
}

// Settle the interrupted session, then every other session this process owns (its
// subagents), so none stays running with a dead owner. Subagent actors in MiMo v0.1.12
// packages/opencode/src/actor/turn.ts:33-37 end an interrupted turn as idle/cancelled;
// serve applies the same owner-scoped settle in serve-shutdown.ts.
export function settleInterruptedRun(input: {
  sessionID: SessionID
  owner: string
  supervisorInstanceID?: string
  busyTimeoutMs: number
}) {
  settleInterruptedRunState({ sessionID: input.sessionID, busyTimeoutMs: input.busyTimeoutMs })
  settleInterruptedRunState({
    owner: input.owner,
    supervisorInstanceID: input.supervisorInstanceID,
    busyTimeoutMs: input.busyTimeoutMs,
  })
}
