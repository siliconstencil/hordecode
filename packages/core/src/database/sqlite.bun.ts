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

    // DBX (PARITY deviation): bounded statement retry, BUSY/LOCKED only.
    const RETRY_DELAYS = [0, 250, 500, 1000, 2000]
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
    const ambiguous = (query: string) => /^\s*(COMMIT|END)\b/i.test(query)
    const retry = <A>(query: string, once: Effect.Effect<A, SqlError>) =>
      Effect.gen(function* () {
        // DBX: the test harness shares one pid-scoped file across isolated module
        // registries and keeps its fast-fail behavior; the product retries.
        const started = Date.now()
        for (let attempt = 0; ; attempt++) {
          const exit = yield* Effect.exit(once)
          if (Exit.isSuccess(exit)) return exit.value
          const error = Cause.squash(exit.cause)
          // PARITY deviation: count BUSY/LOCKED observations for `db status`.
          if (busy(error)) DatabaseHealth.recordBusy()
          if (
            ambiguous(query) ||
            !busy(error) ||
            attempt >= RETRY_DELAYS.length - 1 ||
            Date.now() - started > 20000
          )
            return yield* Effect.fail(error as SqlError)
          yield* Effect.sleep(RETRY_DELAYS[attempt + 1]!)
        }
      })
    // DBX: tests keep the exact pre-retry execution path; the product wraps it.
    const attempt = <A>(query: string, once: Effect.Effect<A, SqlError>) => retry(query, once)
    const runOnce = (query: string, params: ReadonlyArray<unknown> = []) =>
      Effect.withFiber<Array<Record<string, unknown>>, SqlError>((fiber) => {
        const statement = native.query(query)
        // @ts-ignore bun-types missing safeIntegers method, fixed in https://github.com/oven-sh/bun/pull/26627
        statement.safeIntegers(Context.get(fiber.context, Client.SafeIntegers))
        try {
          return Effect.succeed((statement.all(...(params as any)) ?? []) as Array<Record<string, unknown>>)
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
        // @ts-ignore bun-types missing safeIntegers method, fixed in https://github.com/oven-sh/bun/pull/26627
        statement.safeIntegers(Context.get(fiber.context, Client.SafeIntegers))
        try {
          return Effect.succeed((statement.values(...(params as any)) ?? []) as Array<unknown[]>)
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
      if (config.disableWAL !== true) {
        // MRACE: wait for a concurrent first-starter before switching journal
        // mode. journal_mode takes an exclusive lock; with the default 0ms
        // busy_timeout a competing bootstrap made this PRAGMA fail at once
        // (measured on a fresh DB, 2026-12-01). SQLite can also return
        // SQLITE_BUSY without invoking the busy handler, so retry briefly.
        native.run("PRAGMA busy_timeout = 5000;")
        for (let attempt = 0; ; attempt++) {
          try {
            native.run("PRAGMA journal_mode = WAL;")
            break
          } catch (err) {
            if (attempt >= 100 || !/busy|locked/i.test(String(err))) throw err
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
          }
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
