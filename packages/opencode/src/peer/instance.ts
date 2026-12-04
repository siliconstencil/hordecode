import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { and, eq, lt, ne } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import * as PeerIdentity from "./identity"
import { PeerInstanceTable } from "./sql"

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

// STALL1: the row is keyed by the process id, so init must run one heartbeat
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

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const config = yield* Config.Service

    const protocol = () =>
      Effect.map(config.get(), (info) =>
        info.peer?.enabled ? PeerIdentity.PROTOCOL : PeerIdentity.PROTOCOL_NONE,
      )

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
        .pipe(Effect.orDie)
    })

    const sweep = Effect.fn("PeerInstance.sweep")(function* () {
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
        .pipe(Effect.orDie)
    })

    const heartbeat = Effect.fn("PeerInstance.heartbeat")(function* () {
      yield* register()
      yield* sweep()
    })

    const init = Effect.fn("PeerInstance.init")(function* () {
      if (started) return
      started = true
      yield* heartbeat()
      loops += 1
      yield* Effect.sleep(HEARTBEAT_MS).pipe(
        Effect.andThen(heartbeat()),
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
