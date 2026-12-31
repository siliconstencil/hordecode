import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import type { Database as Storage } from "@opencode-ai/core/storage"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { and, eq, lt, ne, notInArray } from "drizzle-orm"
import { Cause, Context, Effect, Exit, Layer } from "effect"
import * as PeerIdentity from "./identity"
import { PeerInstanceTable, PeerSessionTable } from "./sql"

export const HEARTBEAT_MS = PeerIdentity.HEARTBEAT_MS
export const STALE_MS = PeerIdentity.STALE_MS

export interface Interface {
  // Register this process and start its heartbeat. Idempotent.
  readonly init: () => Effect.Effect<void>
  // Upsert one heartbeat row, then mark rows older than STALE_MS stale.
  readonly heartbeat: () => Effect.Effect<void>
  // Mark every active row older than STALE_MS stale.
  readonly sweep: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/PeerInstance") {}

// The row is keyed by the process id, so init must run one heartbeat
// loop per process, not one per project bootstrap.
let started = false
let loops = 0

export function resetStartedForTest() {
  started = false
  loops = 0
}

export function heartbeatLoopsForTest() {
  return loops
}

// Mark this process's instance row stopped (same write as the layer finalizer below). Called
// from the TUI worker shutdown, which did not reach that finalizer (rows of
// exited TUIs stayed `active`).
export function markStopped(db: Pick<Storage.TxOrDb, "update">, now = Date.now()) {
  db.update(PeerInstanceTable)
    .set({ state: "stopped", heartbeat_at: now })
    .where(eq(PeerInstanceTable.id, PeerIdentity.id))
    .run()
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const config = yield* Config.Service

    const protocol = () =>
      Effect.map(config.get(), (info) =>
        info.peer?.enabled ? PeerIdentity.PROTOCOL : PeerIdentity.PROTOCOL_NONE,
      )

    // A transient DB error (SQLITE_BUSY etc.) must not kill the 30 s liveness
    // loop. Failures are logged once per streak and swallowed; the cadence is
    // kept and `started` flips only after the first successful write.
    let failing = false

    const register = Effect.fn("PeerInstance.register")(function* () {
      const ctx = yield* InstanceState.context
      const advertised = yield* protocol()
      const now = Date.now()
      yield* db
        .insert(PeerInstanceTable)
        .values({
          id: PeerIdentity.id,
          pid: PeerIdentity.pid,
          directory: ctx.directory,
          protocol: advertised,
          version: PeerIdentity.version,
          started_at: PeerIdentity.startedAt,
          heartbeat_at: now,
          state: "active",
        })
        .onConflictDoUpdate({
          target: PeerInstanceTable.id,
          set: {
            pid: PeerIdentity.pid,
            directory: ctx.directory,
            protocol: advertised,
            version: PeerIdentity.version,
            heartbeat_at: now,
            state: "active",
          },
        })
        .run()
    })

    const sweepRaw = Effect.fn("PeerInstance.sweepRaw")(function* () {
      const cutoff = Date.now() - STALE_MS
      yield* db
        .update(PeerInstanceTable)
        .set({ state: "stale" })
        .where(
          and(
            eq(PeerInstanceTable.state, "active"),
            lt(PeerInstanceTable.heartbeat_at, cutoff),
            ne(PeerInstanceTable.id, PeerIdentity.id),
          ),
        )
        .run()
    })

    // Hordecode-own: every CLI call registers an instance row, so rows idle past
    // the retention window are deleted on the same sweep. A receiver that is
    // absent from the table is treated as dead, the same as a stale one.
    const pruneRaw = Effect.fn("PeerInstance.pruneRaw")(function* () {
      yield* db
        .delete(PeerInstanceTable)
        .where(
          and(
            lt(PeerInstanceTable.heartbeat_at, Date.now() - PeerIdentity.RETENTION_MS),
            ne(PeerInstanceTable.id, PeerIdentity.id),
          ),
        )
        .run()
      // Hordecode-own: session -> instance rows follow their instance row out.
      // Best effort: a failure here must not fail the heartbeat that called it.
      yield* Effect.suspend(() =>
        db
          .delete(PeerSessionTable)
          .where(notInArray(PeerSessionTable.instance_id, db.select({ id: PeerInstanceTable.id }).from(PeerInstanceTable)))
          .run(),
      ).pipe(Effect.ignoreCause)
    })

    const sweep = Effect.fn("PeerInstance.sweep")(function* () {
      yield* sweepRaw().pipe(Effect.ignore)
      yield* pruneRaw().pipe(Effect.ignore)
    })

    const attempt = Effect.gen(function* () {
      const exit = yield* Effect.exit(Effect.gen(function* () {
        yield* register()
        yield* sweepRaw()
        yield* pruneRaw().pipe(Effect.ignore)
      }))
      if (Exit.isSuccess(exit)) {
        if (failing) {
          failing = false
          yield* Effect.logInfo("peer heartbeat recovered")
        }
        started = true
        return true
      }
      if (!failing) {
        failing = true
        yield* Effect.logWarning("peer heartbeat failed; retrying on the next tick", {
          error: String(Cause.squash(exit.cause)),
        })
      }
      return false
    })

    const heartbeat = Effect.fn("PeerInstance.heartbeat")(function* () {
      yield* attempt
    })

    const init = Effect.fn("PeerInstance.init")(function* () {
      if (started) return
      yield* attempt
      if (loops > 0) return
      loops += 1
      yield* Effect.sleep(HEARTBEAT_MS).pipe(
        Effect.andThen(attempt),
        Effect.forever,
        Effect.forkDetach,
      )
    })

    yield* Effect.addFinalizer(() =>
      db
        .update(PeerInstanceTable)
        .set({ state: "stopped", heartbeat_at: Date.now() })
        .where(eq(PeerInstanceTable.id, PeerIdentity.id))
        .run()
        .pipe(Effect.orDie, Effect.ignore),
    )

    return Service.of({ init, heartbeat, sweep })
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Database.node, Config.node] })

export * as PeerInstance from "./instance"
