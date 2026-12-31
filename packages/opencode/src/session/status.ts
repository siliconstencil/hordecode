import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceState } from "@/effect/instance-state"
import { SessionID } from "./schema"
import { Effect, Layer, Context } from "effect"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionStatusEvent } from "@opencode-ai/schema/session-status-event"
import { Database } from "@opencode-ai/core/database/database"
import { eq, and, or } from "drizzle-orm"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { TaskTable } from "@opencode-ai/task/task.sql"


export const Info = SessionStatusEvent.Info
export type Info = SessionStatusEvent.Info

export const Event = SessionStatusEvent

// Synchronous process-local mirror of the SessionStatus map, for callbacks that
// cannot yield (the cron scheduler's isLoading predicate). Session IDs are
// global; idle removes the entry so a finished turn never leaves a stale busy.
export const busySessions = new Set<SessionID>()
export const isBusy = (sessionID: SessionID) => busySessions.has(sessionID)

export interface Interface {
  readonly get: (sessionID: SessionID) => Effect.Effect<Info>
  readonly list: () => Effect.Effect<Map<SessionID, Info>>
  readonly set: (sessionID: SessionID, status: Info) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionStatus") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const events = yield* EventV2Bridge.Service
    const { db } = yield* Database.Service

    const state = yield* InstanceState.make(
      Effect.fn("SessionStatus.state")(() => Effect.succeed(new Map<SessionID, Info>())),
    )

    const get = Effect.fn("SessionStatus.get")(function* (sessionID: SessionID) {
      const data = yield* InstanceState.get(state)
      return data.get(sessionID) ?? { type: "idle" as const }
    })

    const list = Effect.fn("SessionStatus.list")(function* () {
      return new Map(yield* InstanceState.get(state))
    })

    // Auditability: finished children stay listed and reachable, so the
    // idle transition no longer archives them. Neither opencode-1.19.6 nor mimocode-0.1.12
    // session/status.ts archives on idle; the fork-only archive is dropped, the unfinished-task warning stays.
    const warnUnfinishedChildTasks = (sessionID: SessionID) =>
      Effect.gen(function* () {
        const row = (yield* db
          .select({ parentID: SessionTable.parent_id })
          .from(SessionTable)
          .where(eq(SessionTable.id, sessionID))
          .get()
          .pipe(Effect.orDie)) as { parentID: string | null } | undefined
        if (!row || !row.parentID) return
        const remaining = (yield* db
          .select()
          .from(TaskTable)
          .where(and(eq(TaskTable.session_id, sessionID), or(eq(TaskTable.status, "in_progress"), eq(TaskTable.status, "blocked"))))
          .all()
          .pipe(Effect.orDie)) as Array<{ id: string; status: string }>
        if (remaining.length > 0) {
          yield* Effect.logWarning("child session idle but tasks still non-terminal (manual done required)", {
            sessionID,
            tasks: remaining.map((t) => `${t.id}:${t.status}`).join(", "),
          })
        }
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("child task check failed", { sessionID, error: String(cause) })),
        Effect.catch((e: unknown) => Effect.logWarning("child task check failed", { sessionID, error: String(e) })),
        Effect.ignore,
      )

    const set = Effect.fn("SessionStatus.set")(function* (sessionID: SessionID, status: Info) {
      const data = yield* InstanceState.get(state)
      if (status.type === "idle") busySessions.delete(sessionID)
      else busySessions.add(sessionID)
      yield* events.publish(Event.Status, { sessionID, status })
      if (status.type === "idle") {
        yield* events.publish(Event.Idle, { sessionID })
        data.delete(sessionID)
        // Forked from this fiber so it keeps the instance and logger.
        yield* Effect.forkDetach(warnUnfinishedChildTasks(sessionID))
        return
      }
      data.set(sessionID, status)
    })

    return Service.of({ get, list, set })
  }),
)

export const node = LayerNode.make({ service: Service, layer: layer, deps: [EventV2Bridge.node, Database.node] })

export * as SessionStatus from "./status"
