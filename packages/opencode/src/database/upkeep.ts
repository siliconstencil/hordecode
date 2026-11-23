import { Config } from "@/config/config"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseUpkeep } from "@opencode-ai/core/database/upkeep"
import { Log } from "@opencode-ai/core/util"
import { Duration, Effect, Schedule } from "effect"

const log = Log.create({ service: "db.upkeep" })
const INTERVAL = Duration.seconds(60)
export const STARTUP_GRACE_MS = 2 * 60 * 1000

let started = false

export function inStartupGrace(startedAt: number, now = Date.now()) {
  return now - startedAt < STARTUP_GRACE_MS
}

// One scheduler per process. The DB lease makes it one runner per data home
// even when several processes start this at once. No cycle runs in the first
// two minutes after start; after that, every attempt still waits for the idle
// window.
export function start(config: Config.Interface, database: Database.Interface) {
  if (started) return Effect.void
  if (process.env.NODE_ENV === "test") return Effect.void
  if ((process.env.HORDECODE_DB_UPKEEP ?? process.env.OPENCODE_DB_UPKEEP) === "0") return Effect.void
  started = true
  const startedAt = Date.now()
  return Effect.gen(function* () {
    const policy = DatabaseUpkeep.fromConfig((yield* config.get()).db)
    if (!policy.enabled) {
      yield* Effect.logDebug("db upkeep disabled by config")
      return
    }
    const filename = Database.path()
    const cycle = Effect.gen(function* () {
      if (inStartupGrace(startedAt)) return
      const state = yield* DatabaseUpkeep.idle(database.db, policy.options.idleMs)
      if (!state.idle) return
      const result = yield* DatabaseUpkeep.runCycle(database.db, { filename, options: policy.options })
      if (result.status === "skipped") return
      yield* Effect.logInfo("db upkeep cycle", {
        status: result.status,
        rowsRemoved: result.rowsRemoved,
        batches: result.batches,
        maxBatchMs: result.maxBatchMs,
        maxStatementMs: result.maxStatementMs,
        durationMs: result.durationMs,
        bytesBefore: result.bytesBefore,
        bytesAfter: result.bytesAfter,
        seqMismatch: result.seqMismatch,
        vacuum: result.vacuum?.ran ?? false,
      })
    }).pipe(
      Effect.catchCause((cause) => Effect.sync(() => log.warn("db upkeep cycle failed", { cause: String(cause) }))),
    )
    yield* cycle.pipe(Effect.repeat(Schedule.spaced(INTERVAL)), Effect.forkDetach)
  }).pipe(Effect.catchCause((cause) => Effect.sync(() => log.warn("db upkeep did not start", { cause: String(cause) }))))
}

export * as UpkeepScheduler from "./upkeep"
