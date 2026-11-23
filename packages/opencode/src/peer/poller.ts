import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@/config/config"
import { PeerIdentity } from "./identity"
import { PeerMessage } from "./message"
import { isInterrupted } from "@opencode-ai/inbox/interrupt-latch"
import { sessionPromptRef } from "@opencode-ai/inbox/inbox-ref"
import { sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"

// XH slice 2 wake contract (OD2): one PRAGMA data_version read every 100 ms.
// A change means some other connection committed; only then do we look for
// queued rows. A reader that cannot answer the pragma falls back to a 250 ms
// table signature at the same cadence as the disabled-state idle probe.
export const POLL_MS = 100
export const FALLBACK_MS = 250
// XH slice 3: held first-contact rows are released by sweep, and claim-stale
// rows are requeued there. Once a minute is enough for a five-minute hold and
// keeps the idle path at one small transaction per 600 probes.
export const SWEEP_EVERY = Math.round(60_000 / POLL_MS)

export interface Stats {
  probes: number
  drains: number
  delivered: number
  wakeups: number
  sweeps: number
  dataVersion: number | null
  fallback: boolean
}

export interface ProbeResult {
  changed: boolean
  delivered: number
  version: number | null
  fallback: boolean
}

export interface Interface {
  // Start the process-wide loop once. Later calls are no-ops.
  readonly init: () => Effect.Effect<void>
  // One probe. Exposed so tests can measure cost without sleeping.
  readonly probe: () => Effect.Effect<ProbeResult>
  readonly stats: () => Effect.Effect<Stats>
  readonly running: () => Effect.Effect<boolean>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/PeerPoller") {}

let started = false

export function resetStartedForTest() {
  started = false
}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const config = yield* Config.Service
    const messages = yield* PeerMessage.Service
    const counters: Stats = {
      probes: 0,
      drains: 0,
      delivered: 0,
      wakeups: 0,
      sweeps: 0,
      dataVersion: null,
      fallback: false,
    }
    let lastKey: string | null = null

    const readVersion = Effect.gen(function* () {
      const row = yield* db.get<{ data_version: number }>(sql`PRAGMA data_version`).pipe(Effect.orDie)
      return Number(row?.data_version ?? 0)
    })

    const readSignature = Effect.gen(function* () {
      const row = yield* db
        .get<{ n: number; last: string | null }>(sql`SELECT count(*) AS n, max(id) AS last FROM peer_message`)
        .pipe(Effect.orDie)
      return `${row?.n ?? 0}:${row?.last ?? ""}`
    })

    const drainAll = Effect.gen(function* () {
      const sessionIDs = yield* messages.pending({ instanceId: PeerIdentity.id })
      let delivered = 0
      for (const sessionID of sessionIDs) {
        // A user cancel wins: leave the row durable and let the next user
        // turn's runLoop drain consume it (same rule as the inbox wake).
        if (isInterrupted(sessionID as never)) continue
        const result = yield* messages.drain({
          instanceId: PeerIdentity.id,
          sessionId: sessionID,
          agentID: "main",
        })
        delivered += result.delivered
        const prompt = sessionPromptRef.current
        if (result.delivered > 0 && prompt) {
          counters.wakeups += 1
          yield* prompt
            .loop({ sessionID: sessionID as never, agentID: "main" })
            .pipe(Effect.catchCause(() => Effect.void), Effect.forkDetach)
        }
      }
      if (delivered > 0) counters.delivered += delivered
      return delivered
    })

    const enabled = Effect.map(config.get(), (info) => info.peer?.enabled === true).pipe(
      Effect.catchCause(() => Effect.succeed(false)),
    )

    const probe = Effect.fn("PeerPoller.probe")(function* () {
      counters.probes += 1
      if (counters.probes % SWEEP_EVERY === 0) {
        counters.sweeps += 1
        yield* messages.sweep().pipe(
          Effect.catchCause((cause) => Effect.logWarning("peer sweep failed", { cause })),
        )
      }
      const read = yield* readVersion.pipe(
        Effect.map((value) => ({ ok: true as const, key: String(value) })),
        Effect.catchCause(() => Effect.map(readSignature, (value) => ({ ok: false as const, key: value }))),
      )
      counters.fallback = !read.ok
      const version = read.ok ? Number(read.key) : null
      if (version !== null) counters.dataVersion = version
      const changed = lastKey === null || lastKey !== read.key
      lastKey = read.key
      if (!changed) return { changed: false, delivered: 0, version, fallback: counters.fallback }
      counters.drains += 1
      const delivered = yield* drainAll
      return { changed: true, delivered, version, fallback: counters.fallback }
    })
    const loop = Effect.gen(function* () {
      while (true) {
        const on = yield* enabled
        if (!on) {
          yield* Effect.sleep(FALLBACK_MS)
          continue
        }
        yield* Effect.sleep(POLL_MS)
        yield* probe().pipe(
          Effect.catchCause((cause) => Effect.logWarning("peer poll failed", { cause })),
        )
      }
    })

    const init = Effect.fn("PeerPoller.init")(function* () {
      if (started) return
      started = true
      yield* loop.pipe(Effect.forkDetach)
      yield* Effect.logInfo("peer poller started", { pollMs: POLL_MS })
    })

    const stats = () => Effect.sync(() => ({ ...counters }))
    const running = () => Effect.sync(() => started)

    return Service.of({ init, probe, stats, running })
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [Database.node, Config.node, PeerMessage.node] })

export * as PeerPoller from "./poller"
