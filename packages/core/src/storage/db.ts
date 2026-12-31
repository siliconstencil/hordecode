import { type SQLiteBunDatabase } from "drizzle-orm/bun-sqlite"
import { type SQLiteTransaction } from "drizzle-orm/sqlite-core"
export * from "drizzle-orm"
import { LocalContext } from "@opencode-ai/core/util"
import { lazy } from "@opencode-ai/core/util/lazy"
import { Global } from "@opencode-ai/global"
import { Log } from "@opencode-ai/core/util"
import { NamedError } from "@opencode-ai/shared/util/error"
import z from "zod"
import path from "path"
import { Flag } from "@opencode-ai/core/flag/flag"
import { InstallationChannel } from "@opencode-ai/core/installation/version"
import { InstanceState } from "@opencode-ai/core/effect"
import { iife } from "@opencode-ai/core/util/iife"
import { init } from "#db"
import { retryLog } from "../database/busy-retry"
import { logWriteHold } from "../database/write-hold"

// OPENCODE_MIGRATIONS removed -- dead code (was never called, retained OPENCODE branding)

export const NotFoundError = NamedError.create(
  "NotFoundError",
  z.object({
    message: z.string(),
  }),
)

const log = Log.create({ service: "db" })

export function getChannelPath() {
  if (["latest", "beta", "prod"].includes(InstallationChannel) || Flag.HORDECODE_DISABLE_CHANNEL_DB)
    return path.join(Global.Path.data, "hordecode.db")
  const safe = InstallationChannel.replace(/[^a-zA-Z0-9._-]/g, "-")
  return path.join(Global.Path.data, `hordecode-${safe}.db`)
}

export const Path = iife(() => {
  if (Flag.HORDECODE_DB) {
    if (Flag.HORDECODE_DB === ":memory:" || path.isAbsolute(Flag.HORDECODE_DB)) return Flag.HORDECODE_DB
    return path.join(Global.Path.data, Flag.HORDECODE_DB)
  }
  // OPENCODE_DB isolates the Effect Database (database.ts); storage must resolve to the same file or FK constraints cross databases (database.ts path() mirrors this)
  if (Flag.OPENCODE_DB) {
    if (Flag.OPENCODE_DB === ":memory:" || path.isAbsolute(Flag.OPENCODE_DB)) return Flag.OPENCODE_DB
    return path.join(Global.Path.data, Flag.OPENCODE_DB)
  }
  return getChannelPath()
})

export type Transaction = SQLiteTransaction<"sync", void>

type Client = SQLiteBunDatabase

// Switch to WAL without blocking the event loop. journal_mode takes an
// exclusive lock and SQLite can return SQLITE_BUSY at once; a synchronous retry
// here blocked the loop for about 5 s per open while another connection held the
// lock (full opencode suite timeouts). Fail fast and continue: the
// winner sets WAL for the file and the migration Flock serializes migration work.
function enableWal(db: Client) {
  db.run("PRAGMA busy_timeout = 0")
  try {
    db.run("PRAGMA journal_mode = WAL")
  } catch (err) {
    const cause = (err as { cause?: unknown }).cause
    if (!/busy|locked/i.test(`${String(err)} ${cause ? String(cause) : ""}`)) throw err
  } finally {
    db.run("PRAGMA busy_timeout = 5000")
  }
}

export const Client = lazy(() => {
  log.info("opening database", { path: Path })

  const db = init(Path)

  enableWal(db)
  db.run("PRAGMA synchronous = NORMAL")
  db.run("PRAGMA cache_size = -64000")
  db.run("PRAGMA foreign_keys = ON")
  db.run("PRAGMA wal_checkpoint(PASSIVE)")

  bootstrapDatabase(db)

  return db
})

// Idempotent DDL that must exist before migrations run, so a fresh database
// bootstrap never depends on a migration being replayed. IF NOT EXISTS keeps
// this a no-op on already-migrated databases.
export function bootstrapDatabase(db: SQLiteBunDatabase) {
  db.run(`CREATE TABLE IF NOT EXISTS \`supervisor_registry\` (
    \`session_id\` text NOT NULL,
    \`supervisor_id\` text NOT NULL,
    \`mode\` text NOT NULL,
    \`parent_supervisor_id\` text,
    \`status\` text NOT NULL,
    \`last_outcome\` text,
    \`lifecycle\` text NOT NULL,
    \`agent\` text NOT NULL,
    \`description\` text NOT NULL,
    \`context_mode\` text NOT NULL,
    \`context_watermark\` text,
    \`background\` integer NOT NULL,
    \`tools\` text,
    \`last_turn_time\` integer NOT NULL,
    \`turn_count\` integer DEFAULT 0 NOT NULL,
    \`last_activity_time\` integer,
    \`last_error\` text,
    \`instance_id\` text NOT NULL DEFAULT '',
    \`time_completed\` integer,
    \`time_created\` integer NOT NULL,
    \`time_updated\` integer NOT NULL,
    CONSTRAINT \`supervisor_registry_pk\` PRIMARY KEY(\`session_id\`, \`supervisor_id\`),
    CONSTRAINT \`fk_supervisor_registry_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
  )`)

  db.run(`CREATE TABLE IF NOT EXISTS \`supervisor_fork_context\` (
    \`supervisor_id\` text PRIMARY KEY NOT NULL,
    \`session_id\` text NOT NULL REFERENCES \`session\`(\`id\`) ON DELETE CASCADE,
    \`fork_node_id\` text,
    \`parent_run_id\` text,
    \`branch_group_id\` text,
    \`system\` text,
    \`tools\` text,
    \`parent_permission\` text,
    \`inherited_messages\` text,
    \`watermark_msg_id\` text,
    \`model_provider_id\` text,
    \`model_id\` text,
    \`time_created\` integer NOT NULL,
    \`time_updated\` integer NOT NULL
  )`)
  db.run(`CREATE INDEX IF NOT EXISTS \`supervisor_fork_context_session_idx\` ON \`supervisor_fork_context\` (\`session_id\`)`)
  db.run(`CREATE TABLE IF NOT EXISTS \`supervisor_stuck_event\` (
    \`id\` text PRIMARY KEY,
    \`session_id\` text NOT NULL REFERENCES \`session\`(\`id\`) ON DELETE CASCADE,
    \`supervisor_id\` text NOT NULL,
    \`description\` text NOT NULL,
    \`detected_at\` integer NOT NULL,
    \`last_turn_time\` integer NOT NULL,
    \`stuck_duration\` integer NOT NULL,
    \`resolved_at\` integer,
    \`time_created\` integer NOT NULL,
    \`time_updated\` integer NOT NULL
  )`)
  db.run(`CREATE INDEX IF NOT EXISTS \`supervisor_stuck_session_idx\` ON \`supervisor_stuck_event\` (\`session_id\`)`)
  db.run(`CREATE INDEX IF NOT EXISTS \`supervisor_stuck_supervisor_idx\` ON \`supervisor_stuck_event\` (\`supervisor_id\`)`)
  db.run(`CREATE INDEX IF NOT EXISTS \`supervisor_stuck_detected_idx\` ON \`supervisor_stuck_event\` (\`detected_at\`)`)
  db.run(`CREATE TABLE IF NOT EXISTS \`supervisor_task_link\` (
    \`supervisor_id\` TEXT NOT NULL,
    \`session_id\` TEXT NOT NULL REFERENCES \`session\` (\`id\`) ON DELETE CASCADE,
    \`task_id\` TEXT NOT NULL,
    \`role\` TEXT NOT NULL,
    \`time_created\` INTEGER NOT NULL,
    \`time_updated\` INTEGER NOT NULL,
    PRIMARY KEY (\`supervisor_id\`, \`task_id\`)
  )`)
  db.run(`CREATE INDEX IF NOT EXISTS \`supervisor_task_link_task_idx\` ON \`supervisor_task_link\` (\`task_id\`)`)
  db.run(`CREATE INDEX IF NOT EXISTS \`supervisor_task_link_session_idx\` ON \`supervisor_task_link\` (\`session_id\`)`)

  // history_fts_idx (FTS5) is created here so a fresh install has the full-text
  // search index. Its sync triggers are installed by DatabaseMigration.apply()
  // after schema.up() creates history_fts, because SQLite requires the referenced
  // table to exist at CREATE TRIGGER time and the bootstrap runs before schema.up().
  db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS \`history_fts_idx\` USING fts5(
    body_idx,
    content='history_fts',
    content_rowid='rowid',
    tokenize='unicode61 remove_diacritics 1'
  )`)

  // memory_fts_idx (FTS5) closes a fresh-database gap:
  // a fresh install must have the memory full-text index, the same class of gap
  // as history_fts_idx above. `memory_fts` (the content table) is created by
  // schema.up() / migration 20260814225503; the index definition and sync triggers
  // are maintained by the memory service initFts() in packages/memory, which shares
  // this same core Database.Service.
  db.run(`CREATE VIRTUAL TABLE IF NOT EXISTS \`memory_fts_idx\` USING fts5(
    body_idx,
    content='memory_fts',
    content_rowid='id',
    tokenize='unicode61 remove_diacritics 1'
  )`)

  // anchor_trace (mirrored from migration 20260824000001_anchor_trace) so a
  // fresh install creates it without replaying that migration.
  db.run(`CREATE TABLE IF NOT EXISTS "anchor_trace" (
    "id" integer PRIMARY KEY AUTOINCREMENT,
    "session_id" text NOT NULL,
    "task_id" text,
    "queue_ref" text,
    "checkpoint_path" text,
    "source" text NOT NULL,
    "created_at" integer NOT NULL
  )`)
  db.run(`CREATE INDEX IF NOT EXISTS "anchor_trace_session_idx" ON "anchor_trace" ("session_id")`)
  db.run(`CREATE INDEX IF NOT EXISTS "anchor_trace_created_idx" ON "anchor_trace" ("created_at")`)
}

export function close() {
  Client().$client.close()
  Client.reset()
}

export type TxOrDb = Transaction | Client

const ctx = LocalContext.create<{
  tx: TxOrDb
  effects: (() => void | Promise<void>)[]
}>("database")

export function use<T>(callback: (trx: TxOrDb) => T): T {
  try {
    return callback(ctx.use().tx)
  } catch (err) {
    if (err instanceof LocalContext.NotFound) {
      const effects: (() => void | Promise<void>)[] = []
      const client = Client()
      // While an async retry waits (transactionAsync below) the shared connection is at 100 ms. A plain statement has no
      // retry of its own, so it gets the normal wait for its duration instead of failing after 100 ms.
      const waiting = asyncBusyDepth > 0
      if (waiting) client.$client.run("PRAGMA busy_timeout = 5000")
      let result: T
      try {
        result = ctx.provide({ effects, tx: client }, () => callback(client))
      } finally {
        if (waiting) client.$client.run(`PRAGMA busy_timeout = ${ASYNC_BUSY_TIMEOUT_MS}`)
      }
      for (const effect of effects) effect()
      return result
    }
    throw err
  }
}

export function effect(fn: () => any | Promise<any>) {
  const bound = InstanceState.bind(fn)
  try {
    ctx.use().effects.push(bound)
  } catch (err) {
    if (err instanceof LocalContext.NotFound) {
      bound()
      return
    }
    throw err
  }
}

type NotPromise<T> = T extends Promise<any> ? never : T

// The legacy write path had no busy retry. Once the 5 s
// busy_timeout expired, SQLITE_BUSY escaped the caller and ended the turn.
// Retry the whole rolled-back transaction instead, and take the write lock at
// BEGIN so a deferred read-then-write cannot fail on a stale snapshot. The
// callback is DB-work only, so re-running it cannot double-apply a write.
// Upstream opencode-1.19.6 has no legacy storage/db.ts transaction retry; the
// fork's only retry was the Effect SqlClient in database/sqlite.bun.ts.
//
// This API is synchronous: a sleep would block the whole thread, so attempts
// run back to back with no extra wait. Each attempt is bounded by the same
// 5 s busy_timeout, so the worst-case blocked time is 3 x 5000 ms = 15 s.
// Measured: a 6.5 s holder blocked 6149 ms with 0/614 10 ms event-loop ticks;
// a 16 s holder blocked 15020 ms with 0/1502 ticks, then failed. Sharing the
// 120 s Effect budget would block the JS thread up to 120 s, so this path keeps
// the bounded fail-fast budget.
const BUSY_ATTEMPTS = 3

// The synchronous busy wait above holds the only JS thread, so a
// signal handler cannot run between attempts (flake1: 6 s holder delayed
// SIGINT 6047 ms with 0 ticks). The async variant keeps the whole-transaction
// retry but bounds each native wait to 100 ms and yields between attempts; the
// references have only one 5000 ms busy_timeout (opencode-1.19.6
// database.ts:29, MiMo v0.1.12 storage/db.ts:91).
const ASYNC_BUSY_TIMEOUT_MS = 100
const ASYNC_RETRY_DELAY_MS = 100
const LEGACY_BUSY_BUDGET_MS = BUSY_ATTEMPTS * 5000
// The async retry must not restore
// busy_timeout = 5000 after every failed attempt: the 100 ms sleep window
// would leave the shared connection at 5000 ms and any synchronous write would
// block the JS thread for the full wait (delaying SIGINT). Keep 100 ms while any
// async retry loop is active and restore 5000 only when the last one exits.
let asyncBusyDepth = 0

export function isBusyError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; current && depth < 4; depth++) {
    const value = current as { code?: unknown; errno?: unknown; message?: unknown; cause?: unknown }
    if (value.code === 5 || value.code === 6 || value.errno === 5 || value.errno === 6) return true
    if (typeof value.code === "string" && /SQLITE_(BUSY|LOCKED)/.test(value.code)) return true
    if (typeof value.message === "string" && /database (is|table is) locked/i.test(value.message)) return true
    current = value.cause
  }
  return false
}

// Measure write transaction hold time from BEGIN to COMMIT/ROLLBACK.
// The busy retry names the waiting call site.
export function transaction<T>(
  callback: (tx: TxOrDb) => NotPromise<T>,
  options?: {
    behavior?: "deferred" | "immediate" | "exclusive"
    label?: string
  },
): NotPromise<T> {
  try {
    return callback(ctx.use().tx)
  } catch (err) {
    if (err instanceof LocalContext.NotFound) {
      const label = options?.label || callback.name || "unnamed"
      // This synchronous path keeps
      // its 5000 ms wait per attempt even while an async retry loop holds the
      // connection at 100 ms, then restores that previous timeout on exit.
      // Client() stays inside the attempt so a busy bootstrap is retried.
      let client: ReturnType<typeof Client> | undefined
      let previous = 5000
      try {
        for (let attempt = 0; ; attempt++) {
          const effects: (() => void | Promise<void>)[] = []
          let holdStartedAt = 0
          const txCallback = InstanceState.bind((tx: TxOrDb) => {
            holdStartedAt = performance.now()
            return ctx.provide({ tx, effects }, () => callback(tx))
          })
          try {
            if (!client) {
              client = Client()
              previous =
                (client.$client.query("PRAGMA busy_timeout").get() as { timeout?: number } | null)?.timeout ?? 5000
            }
            client.$client.run("PRAGMA busy_timeout = 5000")
            const result = client.transaction(txCallback, { behavior: options?.behavior ?? "immediate" })
            if (holdStartedAt !== 0) {
              const durationMs = performance.now() - holdStartedAt
              holdStartedAt = 0
              logWriteHold(label, durationMs)
            }
            for (const effect of effects) effect()
            return result as NotPromise<T>
          } catch (cause) {
            if (holdStartedAt !== 0) {
              const durationMs = performance.now() - holdStartedAt
              holdStartedAt = 0
              logWriteHold(label, durationMs)
            }
            if (!isBusyError(cause) || attempt + 1 >= BUSY_ATTEMPTS) throw cause
            if (attempt === 0) retryLog.warn("database busy; retrying transaction", { label, delayMs: 0, budgetMs: BUSY_ATTEMPTS * 5000 })
          }
        }
      } finally {
        if (client) client.$client.run(`PRAGMA busy_timeout = ${previous}`)
      }
    }
    throw err
  }
}

export async function transactionAsync<T>(
  callback: (tx: TxOrDb) => NotPromise<T>,
  options?: {
    behavior?: "deferred" | "immediate" | "exclusive"
    label?: string
  },
): Promise<T> {
  try {
    return callback(ctx.use().tx)
  } catch (err) {
    if (err instanceof LocalContext.NotFound) {
      const label = options?.label || callback.name || "unnamed"
      const deadline = Date.now() + LEGACY_BUSY_BUDGET_MS
      // Keep the 100 ms timeout
      // through every retry and sleep; restore 5000 only when the last active
      // async retry loop exits. Client() stays inside the attempt so a busy
      // bootstrap is retried through the yielding loop.
      let client: ReturnType<typeof Client> | undefined
      asyncBusyDepth++
      try {
        for (let attempt = 0; ; attempt++) {
          const effects: (() => void | Promise<void>)[] = []
          let holdStartedAt = 0
          const txCallback = InstanceState.bind((tx: TxOrDb) => {
            holdStartedAt = performance.now()
            return ctx.provide({ tx, effects }, () => callback(tx))
          })
          try {
            client ??= Client()
            client.$client.run(`PRAGMA busy_timeout = ${ASYNC_BUSY_TIMEOUT_MS}`)
            const result = client.transaction(txCallback, { behavior: options?.behavior ?? "immediate" })
            if (holdStartedAt !== 0) {
              logWriteHold(label, performance.now() - holdStartedAt)
              holdStartedAt = 0
            }
            for (const effect of effects) await effect()
            return result as T
          } catch (cause) {
            if (holdStartedAt !== 0) {
              logWriteHold(label, performance.now() - holdStartedAt)
              holdStartedAt = 0
            }
            if (!isBusyError(cause) || Date.now() + ASYNC_RETRY_DELAY_MS > deadline) throw cause
            if (attempt === 0)
              retryLog.warn("database busy; retrying transaction", {
                label,
                delayMs: ASYNC_RETRY_DELAY_MS,
                budgetMs: LEGACY_BUSY_BUDGET_MS,
              })
            await new Promise<void>((resolve) => setTimeout(resolve, ASYNC_RETRY_DELAY_MS))
          }
        }
      } finally {
        asyncBusyDepth--
        if (asyncBusyDepth === 0 && client) client.$client.run("PRAGMA busy_timeout = 5000")
      }
    }
    throw err
  }
}
