import { Database } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import { identity } from "effect/Function"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import * as Reactivity from "effect/unstable/reactivity/Reactivity"
import * as Client from "effect/unstable/sql/SqlClient"
import type { Connection } from "effect/unstable/sql/SqlConnection"
import { classifySqliteError, SqlError } from "effect/unstable/sql/SqlError"
import * as Statement from "effect/unstable/sql/Statement"
import { Sqlite } from "./sqlite"
import { DatabaseHealth } from "./health"
import { RETRY_BUDGET_MS, RETRY_DELAYS_MS, retryLog } from "./busy-retry"
import { logWriteHold, transactionControl, WRITE_HOLD_THRESHOLD_MS, WriteLabel } from "./write-hold"

const ATTR_DB_SYSTEM_NAME = "db.system.name"

const TypeId = "~@opencode-ai/core/database/SqliteBun" as const
type TypeId = typeof TypeId

interface SqliteClient extends Client.SqlClient {
  readonly [TypeId]: TypeId
  readonly config: Config
  readonly export: Effect.Effect<Uint8Array, SqlError>
  readonly loadExtension: (path: string) => Effect.Effect<void, SqlError>
  readonly updateValues: never
}

interface Config {
  readonly filename: string
  readonly readonly?: boolean
  readonly create?: boolean
  readonly readwrite?: boolean
  readonly disableWAL?: boolean
  readonly spanAttributes?: Record<string, unknown>
  readonly transformResultNames?: (str: string) => string
  readonly transformQueryNames?: (str: string) => string
}

interface SqliteConnection extends Connection {
  readonly export: Effect.Effect<Uint8Array, SqlError>
  readonly loadExtension: (path: string) => Effect.Effect<void, SqlError>
}

const make = (options: Config) =>
  Effect.gen(function* () {
    const native = (yield* Sqlite.Native) as Database

    const compiler = Statement.makeCompilerSqlite(options.transformQueryNames)
    const transformRows = options.transformResultNames
      ? Statement.defaultTransforms(options.transformResultNames).array
      : undefined
    // Keep the default equal to configureConnection's 100 ms busy_timeout
    // (see database.ts); 5000 ms blocked the JS thread for the whole wait.
    let connectionBusyTimeout = 100
    // Measure write transaction hold time from BEGIN to COMMIT/ROLLBACK.
    let holdStartedAt = 0
    let holdLabel = "unnamed"

    // DBX (PARITY deviation): bounded statement retry, BUSY/LOCKED only.
    const busy = (cause: unknown) => {
      let current: any = cause
      for (let depth = 0; current && depth < 6; depth++) {
        const code = current.code ?? current.errno
        if (code === 5 || code === 6 || code === "SQLITE_BUSY" || code === "SQLITE_LOCKED") return true
        if (typeof current.message === "string" && /database (is|table is) locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(current.message))
          return true
        current = current.cause ?? current.reason?.cause ?? current.reason
      }
      return false
    }
    // A statement inside a transaction cannot recover from a stale
    // snapshot; the same statement retried against the same snapshot fails
    // again. Transaction control and in-transaction statements are therefore
    // left to the whole-transaction retry at the Database service boundary.
    const boundary = (query: string) => /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(query)
    // The busy retry names the waiting call site.
    const retryStatement = <A>(query: string, once: Effect.Effect<A, SqlError>, label: string) =>
      Effect.gen(function* () {
        // DBX: the test harness shares one pid-scoped file across isolated module
        // registries and keeps its fast-fail behavior; the product retries.
        const deadline = Date.now() + RETRY_BUDGET_MS
        for (let attempt = 0; ; attempt++) {
          const exit = yield* Effect.exit(once)
          if (Exit.isSuccess(exit)) return exit.value
          const error = Cause.squash(exit.cause)
          // PARITY deviation: count BUSY/LOCKED observations for `db status`.
          if (busy(error)) DatabaseHealth.recordBusy()
          // Cap the 2 s delay and retry until the deadline with a 100 ms native wait.
          const delay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]
          if (
            boundary(query) ||
            connectionBusyTimeout === 0 ||
            !busy(error) ||
            Date.now() + delay > deadline
          )
            return yield* Effect.fail(error as SqlError)
          if (attempt === 0) retryLog.warn("database busy; retrying statement", { label, delayMs: delay, budgetMs: RETRY_BUDGET_MS })
          yield* Effect.sleep(delay)
        }
      })
    const retry = <A>(query: string, once: Effect.Effect<A, SqlError>): Effect.Effect<A, SqlError> =>
      Effect.withFiber((fiber) =>
        Context.getOption(fiber.context, client.transactionService)._tag === "Some"
          ? once
          : retryStatement(query, once, Context.getReferenceUnsafe(fiber.context, WriteLabel)),
      )
    // DBX: tests keep the exact pre-retry execution path; the product wraps it.
    const attempt = <A>(query: string, once: Effect.Effect<A, SqlError>) => {
      const timeout = /\bPRAGMA\s+busy_timeout\s*=\s*(\d+)\b/i.exec(query)
      if (timeout) connectionBusyTimeout = Number(timeout[1])
      return retry(query, once)
    }
    const runOnce = (query: string, params: ReadonlyArray<unknown> = []) =>
      Effect.withFiber<Array<Record<string, unknown>>, SqlError>((fiber) => {
        const statement = native.query(query)
        const control = transactionControl(query)
        // @ts-ignore bun-types missing safeIntegers method, fixed in https://github.com/oven-sh/bun/pull/26627
        statement.safeIntegers(Context.get(fiber.context, Client.SafeIntegers))
        try {
          const rows = (statement.all(...(params as any)) ?? []) as Array<Record<string, unknown>>
          if (control === "begin") {
            holdStartedAt = performance.now()
            holdLabel = Context.getReferenceUnsafe(fiber.context, WriteLabel)
          } else if (control === "finish" && holdStartedAt !== 0) {
            const durationMs = performance.now() - holdStartedAt
            holdStartedAt = 0
            if (durationMs > WRITE_HOLD_THRESHOLD_MS) logWriteHold(holdLabel, durationMs)
          }
          return Effect.succeed(rows)
        } catch (cause) {
          return Effect.fail(
            new SqlError({
              reason: classifySqliteError(cause, { message: "Failed to execute statement", operation: "execute" }),
            }),
          )
        }
      })

    const runValuesOnce = (query: string, params: ReadonlyArray<unknown> = []) =>
      Effect.withFiber<Array<unknown[]>, SqlError>((fiber) => {
        const statement = native.query(query)
        const control = transactionControl(query)
        // @ts-ignore bun-types missing safeIntegers method, fixed in https://github.com/oven-sh/bun/pull/26627
        statement.safeIntegers(Context.get(fiber.context, Client.SafeIntegers))
        try {
          const rows = (statement.values(...(params as any)) ?? []) as Array<unknown[]>
          if (control === "begin") {
            holdStartedAt = performance.now()
            holdLabel = Context.getReferenceUnsafe(fiber.context, WriteLabel)
          } else if (control === "finish" && holdStartedAt !== 0) {
            const durationMs = performance.now() - holdStartedAt
            holdStartedAt = 0
            if (durationMs > WRITE_HOLD_THRESHOLD_MS) logWriteHold(holdLabel, durationMs)
          }
          return Effect.succeed(rows)
        } catch (cause) {
          return Effect.fail(
            new SqlError({
              reason: classifySqliteError(cause, { message: "Failed to execute statement", operation: "execute" }),
            }),
          )
        }
      })

    const connection = identity<SqliteConnection>({
      execute(query, params, transformRows) {
        return transformRows ? Effect.map(attempt(query, runOnce(query, params)), transformRows) : attempt(query, runOnce(query, params))
      },
      executeRaw(query, params) {
        return attempt(query, runOnce(query, params))
      },
      executeValues(query, params) {
        return attempt(query, runValuesOnce(query, params))
      },
      executeUnprepared(query, params, transformRows) {
        return this.execute(query, params, transformRows)
      },
      executeStream() {
        return Stream.die("executeStream not implemented")
      },
      export: Effect.try({
        try: () => native.serialize(),
        catch: (cause) =>
          new SqlError({
            reason: classifySqliteError(cause, { message: "Failed to export database", operation: "export" }),
          }),
      }),
      loadExtension: (path) =>
        Effect.try({
          try: () => native.loadExtension(path),
          catch: (cause) =>
            new SqlError({
              reason: classifySqliteError(cause, { message: "Failed to load extension", operation: "loadExtension" }),
            }),
        }),
    })

    const semaphore = yield* Semaphore.make(1)
    const acquirer = semaphore.withPermits(1)(Effect.succeed(connection))
    const transactionAcquirer = Effect.uninterruptibleMask((restore) => {
      const fiber = Fiber.getCurrent()!
      const scope = Context.getUnsafe(fiber.context, Scope.Scope)
      return Effect.as(
        Effect.tap(restore(semaphore.take(1)), () => Scope.addFinalizer(scope, semaphore.release(1))),
        connection,
      )
    })

    const client = Object.assign(
      (yield* Client.make({
        acquirer,
        compiler,
        transactionAcquirer,
        spanAttributes: [
          ...(options.spanAttributes ? Object.entries(options.spanAttributes) : []),
          [ATTR_DB_SYSTEM_NAME, "sqlite"],
        ],
        transformRows,
      })) as SqliteClient,
      {
        [TypeId]: TypeId,
        config: options,
        export: Effect.flatMap(acquirer, (_) => _.export),
        loadExtension: (path: string) => Effect.flatMap(acquirer, (_) => _.loadExtension(path)),
      },
    )

    return client
  })

const nativeLayer = (config: Config) =>
  Layer.effect(
    Sqlite.Native,
    Effect.gen(function* () {
      const native = new Database(config.filename, {
        readonly: config.readonly,
        readwrite: config.readwrite ?? true,
        create: config.create ?? true,
      })
      yield* Effect.addFinalizer(() => Effect.sync(() => native.close()))
      // A new empty file is created INCREMENTAL (before journal_mode writes the header).
      // Upstream opencode v1.19.6 database/sqlite.bun.ts never sets auto_vacuum.
      // The probe can hit SQLITE_BUSY while a concurrent first starter writes the header; then skip it.
      try {
        if (config.readonly !== true && (native.query("PRAGMA page_count").get() as { page_count: number } | null)?.page_count === 0)
          native.run("PRAGMA auto_vacuum = INCREMENTAL")
      } catch {}
      if (config.disableWAL !== true) {
        // Fail fast instead of blocking the event loop. journal_mode can
        // return SQLITE_BUSY at once while another first starter holds the lock;
        // tolerate it, a later open switches the file. The default
        // busy timeout is 0, so no pragma is needed here.
        try {
          native.run("PRAGMA journal_mode = WAL;")
        } catch (err) {
          if (!/busy|locked/i.test(String(err))) throw err
        }
      }
      return native
    }),
  )

const sqliteLayer = (config: Config) => Layer.effect(Client.SqlClient, make(config))

const drizzleLayer = Layer.effect(
  Sqlite.Drizzle,
  Effect.gen(function* () {
    return drizzle({ client: (yield* Sqlite.Native) as Database })
  }),
)

export const layer = (config: Config) => {
  const native = nativeLayer(config)
  return Layer.merge(native, Layer.merge(sqliteLayer(config), drizzleLayer).pipe(Layer.provide(native))).pipe(
    Layer.provide(Reactivity.layer),
  )
}
