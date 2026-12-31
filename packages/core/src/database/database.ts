export * as Database from "./database"

import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { layer as sqliteLayer } from "#sqlite"
import * as Cause from "effect/Cause"
import { Context, Effect, Exit, Layer } from "effect"
import { Global } from "../global"
import { Flag } from "../flag/flag"
import { isAbsolute, join } from "path"
import { DatabaseMigration } from "./migration"
import { DatabaseMaintenance } from "./maintenance"
import { Path as StorageDbPath } from "../storage/db"
import { makeGlobalNode } from "../effect/app-node"
import { enter as enterWriter, exit as exitWriter } from "./writer-gate"
import { RETRY_BUDGET_MS, RETRY_DELAYS_MS, retryLog } from "./busy-retry"
import { WriteLabel } from "./write-hold"
import type { SqlError } from "effect/unstable/sql/SqlError"

// A deferred transaction that reads before it writes upgrades its
// snapshot on the first write and fails at once with SQLITE_BUSY/BUSY_SNAPSHOT;
// busy_timeout does not apply and retrying the statement reuses the stale
// snapshot. Default write transactions to BEGIN IMMEDIATE and retry the whole
// rolled-back transaction, which is the only level that can recover. Upstream
// opencode-1.19.6 has neither: it leaves the drizzle default (deferred) and has
// no transaction retry.

function lockError(error: unknown) {
  let current: unknown = error
  for (let depth = 0; current && depth < 6; depth++) {
    const value = current as { code?: unknown; errno?: unknown; message?: unknown; cause?: unknown; reason?: { cause?: unknown; _tag?: unknown }; _tag?: unknown }
    if (value.code === 5 || value.code === 6 || value.code === 517) return true
    if (value.errno === 5 || value.errno === 6 || value.errno === 517) return true
    if (typeof value.code === "string" && /SQLITE_(BUSY|LOCKED)/.test(value.code)) return true
    if (value._tag === "LockTimeoutError" || value.reason?._tag === "LockTimeoutError") return true
    if (typeof value.message === "string" && /database (is|table is) locked/i.test(value.message)) return true
    current = value.cause ?? value.reason?.cause ?? value.reason
  }
  return false
}

// The busy retry names the waiting call site. Callbacks must be
// DB-only: a lock error rolls the transaction back and retryTransaction runs
// the callback again, so non-DB side effects must stay outside the callback.
function retryTransaction<A, E, R>(run: () => Effect.Effect<A, E, R>, label: string): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const deadline = Date.now() + RETRY_BUDGET_MS
    for (let attempt = 0; ; attempt++) {
      const exit = yield* Effect.exit(run())
      if (Exit.isSuccess(exit)) return exit.value
      const error = Cause.squash(exit.cause)
      // The 100 ms native wait yields, so cap the delay at 2 s and retry until the deadline.
      const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]
      if (!lockError(error) || Date.now() + delay > deadline)
        return yield* Effect.failCause(exit.cause)
      if (attempt === 0) retryLog.warn("database busy; retrying transaction", { label, delayMs: delay, budgetMs: RETRY_BUDGET_MS })
      yield* Effect.sleep(delay)
    }
  })
}

const makeDatabase = EffectDrizzleSqlite.makeWithDefaults()
type RawDatabase = Effect.Success<typeof makeDatabase>
type TransactionContext = Parameters<Parameters<RawDatabase["transaction"]>[0]>[0]
type TransactionConfig = { behavior?: "deferred" | "immediate" | "exclusive"; label?: string }
// Callers can name the transaction for write-hold and busy retry logs.
type DatabaseShape = RawDatabase & {
  transaction: <A, E, R>(
    transaction: (tx: TransactionContext) => Effect.Effect<A, E, R>,
    config?: TransactionConfig,
  ) => Effect.Effect<A, E | SqlError, R>
}

export interface Interface {
  db: DatabaseShape
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/storage/Database") {}

// The connection pragmas of the effect path. The journal mode switch
// is not repeated here: the native connection layer performs it with
// fail-fast semantics, and repeating it through the effect client blocks for
// seconds in SQLite's WAL transition and then fails when another connection
// holds the lock.
export function configureConnection(db: DatabaseShape) {
  return Effect.gen(function* () {
    yield* db.run("PRAGMA synchronous = NORMAL")
    // Opencode v1.19.6 database.ts:27-33 and MiMo v0.1.12 storage/db.ts:89-94
    // wait 5000 ms with no retry, blocking the JS thread; uses the legacy
    // async path's 100 ms timeout so retries yield through Effect.sleep.
    yield* db.run("PRAGMA busy_timeout = 100")
    yield* db.run("PRAGMA cache_size = -64000")
    yield* db.run("PRAGMA foreign_keys = ON")
    yield* db.run("PRAGMA wal_checkpoint(PASSIVE)")
  })
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const raw = yield* makeDatabase
    // DBX: mark every service-level transaction open so hot-path legacy writes
    // can yield on the JS thread instead of blocking the transaction fiber.
    const db = new Proxy(raw, {
      get(target, prop) {
        if (prop === "transaction")
          return (...args: Parameters<typeof target.transaction>) => {
            const config = args[1] as TransactionConfig | undefined
            const label = config?.label || args[0]?.name || "unnamed"
            return retryTransaction(
              () =>
                Effect.flatMap(Effect.sync(() => enterWriter()), () =>
                  Effect.ensuring(
                    target.transaction(args[0], {
                      ...(config ?? {}),
                      behavior: config?.behavior ?? "immediate",
                    } as never).pipe(Effect.provideService(WriteLabel, label)),
                    Effect.sync(() => exitWriter()),
                  ),
                ),
              label,
            )
          }
        const value = Reflect.get(target, prop, target)
        return typeof value === "function" ? value.bind(target) : value
      },
    }) as unknown as DatabaseShape

    yield* assertSupportedRuntimeSchema(db)
    yield* configureConnection(db)
    yield* DatabaseMigration.apply(db)
    const maintenance = DatabaseMaintenance.fromEnv()
    if (maintenance) yield* DatabaseMaintenance.run(db, maintenance)

    return { db }
  }).pipe(Effect.orDie),
)

// sqliteLayer is self-contained (bundles nativeLayer + Reactivity), so the
// provided layer is fully satisfied; pin the R to never so consumers
// (Layer.build, Effect.provide chains) don't inherit an unprovable requirement.
export function layerFromPath(filename: string) {
  return layer.pipe(Layer.provide(sqliteLayer({ filename }))) as Layer.Layer<Service, never, never>
}

export function path() {
  // HORDECODE_DB wins, as in storage/db.ts Path; checking OPENCODE_DB first opened two
  // database files when both were set (session tables in one, storage rows in the other).
  if (Flag.HORDECODE_DB) return StorageDbPath
  if (Flag.OPENCODE_DB) {
    if (Flag.OPENCODE_DB === ":memory:" || isAbsolute(Flag.OPENCODE_DB)) return Flag.OPENCODE_DB
    return join(Global.Path.data, Flag.OPENCODE_DB)
  }
  // Must resolve to the same file as the storage path (storage/db.ts) --
  // the two worlds share one database. storage/db.ts honors HORDECODE_DB and
  // HORDECODE_DISABLE_CHANNEL_DB (default true => plain hordecode.db).
  return StorageDbPath
}

export function assertSupportedRuntimeSchema(db: any) {
  return Effect.gen(function* () {
    const uv = yield* Effect.orElseSucceed(db.get("PRAGMA user_version"), () => ({ user_version: 0 }) as any)
    const hasTable = yield* Effect.orElseSucceed(
      db.get("SELECT COUNT(*) as n FROM sqlite_master WHERE type='table' AND name='runtime_schema_version'"),
      () => ({ n: 0 }) as any,
    )
    const rv = hasTable?.n > 0
      ? yield* Effect.orElseSucceed(db.get('SELECT minimum_version FROM "runtime_schema_version" WHERE id=1'), () => null as any)
      : null
    const effective = Math.max((uv as any)?.user_version ?? 0, (rv as any)?.minimum_version ?? 0)
    // 4: archive tiers (cold sessions present); see cold.ts GUARD_VERSION.
    if (effective > 4) return yield* Effect.die("upgrade-required: downgrade_guard - database minimum_runtime_schema_version=" + effective + " requires newer binary; with a newer binary run `horde db restore all` to downgrade")
  })
}

// layerFromPath is fully self-contained (sqliteLayer bundles nativeLayer +
// Reactivity), so the node has no dependencies. The suspended layer's R must
// be pinned to never: DatabaseMigration's Migration type annotates its effects
// Effect<void, unknown, unknown>, which would otherwise leak an unprovable
// unknown requirement into CheckDependencies.
export const node = makeGlobalNode({ service: Service, layer: Layer.suspend(() => layerFromPath(path())) as Layer.Layer<Service, never, never>, deps: [] })
