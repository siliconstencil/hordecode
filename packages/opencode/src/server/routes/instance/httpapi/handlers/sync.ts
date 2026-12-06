import { Workspace } from "@/control-plane/workspace"
import * as InstanceState from "@/effect/instance-state"
import { Session } from "@/session/session"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { EventV2Bridge } from "@/event-v2-bridge"
import { EventTable } from "@opencode-ai/core/event/sql"
import { sameDirectory } from "@/session/session-scope"
import { and } from "drizzle-orm"
import { eq } from "drizzle-orm"
import { lte } from "drizzle-orm"
import { not } from "drizzle-orm"
import { or } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { Effect, Scope } from "effect"
import { HttpApiBuilder, HttpApiError } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"
import { HistoryPayload, ReplayPayload, SessionPayload } from "../groups/sync"

export const syncHandlers = HttpApiBuilder.group(InstanceHttpApi, "sync", (handlers) =>
  Effect.gen(function* () {
    const workspace = yield* Workspace.Service
    const session = yield* Session.Service
    const scope = yield* Scope.Scope
    const events = yield* EventV2Bridge.Service
    const { db } = yield* Database.Service

    const start = Effect.fn("SyncHttpApi.start")(function* () {
      yield* workspace
        .startWorkspaceSyncing((yield* InstanceState.context).project.id)
        .pipe(Effect.ignore, Effect.forkIn(scope))
      return true
    })

    const replay = Effect.fn("SyncHttpApi.replay")(function* (ctx: { payload: typeof ReplayPayload.Type }) {
      const payload: EventV2.SerializedEvent[] = ctx.payload.events.map((event) => ({
        id: event.id,
        aggregateID: event.aggregateID,
        seq: event.seq,
        type: event.type,
        data: { ...event.data },
      }))
      const first = payload[0]
      if (!first || payload.some((event, index) => event.aggregateID !== first.aggregateID || event.seq !== index))
        return yield* new HttpApiError.BadRequest({})
      const source = first.aggregateID
      yield* Effect.logInfo("sync replay requested", {
        sessionID: source,
        events: payload.length,
        first: payload[0]?.seq,
        last: payload.at(-1)?.seq,
        directory: ctx.payload.directory,
      })
      const ownerID = yield* InstanceState.workspaceID
      yield* events.replayAll(payload, { ownerID, strictOwner: true })
      yield* Effect.logInfo("sync replay complete", {
        sessionID: source,
        events: payload.length,
        first: payload[0]?.seq,
        last: payload.at(-1)?.seq,
      })
      return { sessionID: source }
    })

    const steal = Effect.fn("SyncHttpApi.steal")(function* (ctx: { payload: typeof SessionPayload.Type }) {
      const workspaceID = yield* InstanceState.workspaceID
      if (!workspaceID) return yield* new HttpApiError.BadRequest({})

      yield* session.setWorkspace({ sessionID: ctx.payload.sessionID, workspaceID })

      yield* Effect.logInfo("sync session stolen", { sessionID: ctx.payload.sessionID, workspaceID })

      return { sessionID: ctx.payload.sessionID }
    })

    const history = Effect.fn("SyncHttpApi.history")(function* (ctx: { payload: typeof HistoryPayload.Type }) {
      // Seed the descent with the SX3 comparison on the distinct stored
      // spellings; the matched set is one JSON parameter (json_each), not an
      // unbounded IN list. Reference: packages/opencode/src/session/session-scope.ts:12-41.
      const directory = yield* InstanceState.directory
      const spellings = yield* db
        .all<{ directory: string }>(sql`SELECT DISTINCT directory FROM session WHERE directory IS NOT NULL`)
        .pipe(Effect.orDie)
      const matched = spellings.map((row) => row.directory).filter((value) => sameDirectory(value, directory))
      if (matched.length === 0) return []
      const scoped = sql`${EventTable.aggregate_id} IN (
        WITH RECURSIVE admitted(id, depth) AS (
          SELECT id, 0 FROM session
          WHERE directory IN (SELECT value FROM json_each(${JSON.stringify(matched)}))
          UNION
          SELECT child.id, parent.depth + 1
          FROM session child JOIN admitted parent ON child.parent_id = parent.id
          WHERE parent.depth < 64
        )
        SELECT id FROM admitted
      )`
      const exclude = Object.entries(ctx.payload)
      const filters =
        exclude.length > 0
          ? [scoped, not(or(...exclude.map(([id, seq]) => and(eq(EventTable.aggregate_id, id), lte(EventTable.seq, seq))))!)]
          : [scoped]
      const rows = yield* db
        .all<{
          id: string
          aggregate_id: string
          seq: number
          type: string
          data: string | Record<string, unknown>
        }>(sql`SELECT * FROM ${EventTable} WHERE ${and(...filters)} ORDER BY ${EventTable.seq}`)
        .pipe(Effect.orDie)
      return rows.map((row) => ({
        ...row,
        id: row.id as EventV2.ID,
        data: typeof row.data === "string" ? JSON.parse(row.data) : row.data,
      }))
    })

    return handlers.handle("start", start).handle("replay", replay).handle("steal", steal).handle("history", history)
  }),
)
