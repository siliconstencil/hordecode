export * as DatabaseUpkeep from "./upkeep"

import { and, eq } from "drizzle-orm"
import { sql } from "drizzle-orm"
import { Duration, Effect } from "effect"
import type { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { statSync, statfsSync } from "node:fs"
import { dirname } from "node:path"
import { DbUpkeepTable } from "./upkeep.sql"
import { busyErrors } from "./health"

type Database = EffectDrizzleSqlite.EffectSQLiteDatabase

export const LEASE_TTL_MS = 5 * 60 * 1000

export type Options = {
  batchSize: number
  cycleBudgetMs: number
  idleMs: number
  minSizeBytes: number
  vacuum: "manual" | "auto"
}

export const DEFAULTS: Options = {
  batchSize: 5000,
  cycleBudgetMs: 60_000,
  idleMs: 10 * 60 * 1000,
  minSizeBytes: 128 * 1024 * 1024,
  vacuum: "manual",
}

export type Config = {
  upkeep?: boolean
  idle_minutes?: number
  batch_size?: number
  cycle_budget_ms?: number
  min_size_mb?: number
  vacuum?: "manual" | "auto"
}

export function fromConfig(config: Config | undefined) {
  const enabled = config?.upkeep !== false
  return {
    enabled,
    options: {
      batchSize: positive(config?.batch_size, DEFAULTS.batchSize),
      cycleBudgetMs: positive(config?.cycle_budget_ms, DEFAULTS.cycleBudgetMs),
      idleMs: nonNegative(config?.idle_minutes, DEFAULTS.idleMs / 60_000) * 60_000,
      minSizeBytes: nonNegative(config?.min_size_mb, DEFAULTS.minSizeBytes / (1024 * 1024)) * 1024 * 1024,
      vacuum: config?.vacuum === "auto" ? "auto" : "manual",
    } satisfies Options,
  }
}

function positive(value: number | undefined, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback
}

function nonNegative(value: number | undefined, fallback: number) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback
}

export type VacuumResult = {
  ran: boolean
  reason?: string
  durationMs?: number
  beforeBytes: number
  afterBytes: number
  beforeFreePages: number
  afterFreePages: number
}

export type CycleResult = {
  status: "ok" | "partial" | "skipped" | "error"
  reason?: string
  rowsRemoved: number
  batches: number
  maxBatchMs: number
  durationMs: number
  bytesBefore: number
  bytesAfter: number
  seqMismatch: number
  vacuum?: VacuumResult
}

const candidates = `
  (
    e.type LIKE 'message.part.updated.%'
    OR e.type LIKE 'message.updated.%'
    OR e.type LIKE 'session.updated.%'
    OR e.type LIKE 'session.next.tool.progress.%'
  )`

const entity = `
  CASE
    WHEN e.type LIKE 'message.part.updated.%' THEN json_extract(e.data, '$.part.id')
    WHEN e.type LIKE 'message.updated.%' THEN json_extract(e.data, '$.info.id')
    WHEN e.type LIKE 'session.updated.%' THEN json_extract(e.data, '$.info.id')
    ELSE json_extract(e.data, '$.assistantMessageID') || ':' || json_extract(e.data, '$.callID')
  END`

const kind = `
  CASE
    WHEN e.type LIKE 'message.part.updated.%' THEN 'part'
    WHEN e.type LIKE 'message.updated.%' THEN 'message'
    WHEN e.type LIKE 'session.updated.%' THEN 'session'
    ELSE 'tool_progress'
  END`

// A row is a victim only when every gate holds: it is a snapshot type, a newer
// row for the same entity exists, the aggregate is unowned and not a workspace,
// the session has been idle for the whole window and no turn is running.
function victimSelect(idleMs: number, now: number) {
  const cutoff = Math.floor(now - idleMs)
  return `
    SELECT id FROM (
      SELECT id, ROW_NUMBER() OVER (PARTITION BY aggregate_id, kind, entity ORDER BY seq DESC) AS rn
      FROM (
        SELECT e.id, e.aggregate_id, e.seq, ${kind} AS kind, ${entity} AS entity
        FROM event e
        JOIN event_sequence s ON s.aggregate_id = e.aggregate_id
        JOIN session ss ON ss.id = e.aggregate_id
        WHERE ${candidates}
          AND s.owner_id IS NULL
          AND ss.workspace_id IS NULL
          AND ss.time_updated <= ${cutoff}
          AND NOT EXISTS (
            SELECT 1 FROM session_run_state r
            WHERE r.session_id = e.aggregate_id AND r.status = 'running'
          )
      )
      WHERE entity IS NOT NULL
    )
    WHERE rn > 1`
}

export function estimateSuperseded(db: Database, idleMs: number, now = Date.now()) {
  return Effect.gen(function* () {
    const row = yield* db
      .get<{ n: number }>(sql.raw(`SELECT COUNT(*) AS n FROM (${victimSelect(idleMs, now)})`))
      .pipe(Effect.orElseSucceed(() => ({ n: 0 })))
    return row?.n ?? 0
  })
}

function sizeOf(filename: string) {
  try {
    return statSync(filename).size
  } catch {
    return 0
  }
}

export function bytes(filename: string) {
  return { main: sizeOf(filename), wal: sizeOf(`${filename}-wal`), shm: sizeOf(`${filename}-shm`) }
}

export function freeDiskBytes(filename: string) {
  try {
    const stat = statfsSync(dirname(filename))
    return Number(stat.bavail) * Number(stat.bsize)
  } catch {
    return 0
  }
}

export type Status = {
  mainBytes: number
  walBytes: number
  shmBytes: number
  pageCount: number
  pageSize: number
  freelistPages: number
  freeBytes: number
  eventRows: number
  estimatedSupersededRows: number
  autoVacuum: number
  journalMode: string
  last: {
    at: number
    status: "ok" | "partial" | "error"
    durationMs: number | null
    rowsRemoved: number | null
    error: string | null
    vacuumAt: number | null
    vacuumDurationMs: number | null
  } | null
  lease: { owner: string; expiresAt: number } | null
  vacuumRecommended: boolean
  busyErrors: number
}

export function status(db: Database, filename: string, idleMs: number, now = Date.now()) {
  return Effect.gen(function* () {
    const sizes = bytes(filename)
    const page = yield* db.get<{ page_count: number; page_size: number }>(sql`PRAGMA page_count`).pipe(
      Effect.orElseSucceed(() => ({ page_count: 0, page_size: 0 })),
    )
    const pageSize = yield* db.get<{ page_size: number }>(sql`PRAGMA page_size`).pipe(
      Effect.orElseSucceed(() => ({ page_size: 0 })),
    )
    const free = yield* db.get<{ freelist_count: number }>(sql`PRAGMA freelist_count`).pipe(
      Effect.orElseSucceed(() => ({ freelist_count: 0 })),
    )
    const autoVacuum = yield* db.get<{ auto_vacuum: number }>(sql`PRAGMA auto_vacuum`).pipe(
      Effect.orElseSucceed(() => ({ auto_vacuum: 0 })),
    )
    const journal = yield* db.get<{ journal_mode: string }>(sql`PRAGMA journal_mode`).pipe(
      Effect.orElseSucceed(() => ({ journal_mode: "" })),
    )
    const events = yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM event`).pipe(
      Effect.orElseSucceed(() => ({ n: 0 })),
    )
    const superseded = yield* estimateSuperseded(db, idleMs, now)
    const row = yield* readLease(db)
    const pages = page?.page_count ?? 0
    const size = pageSize?.page_size ?? 0
    const freePages = free?.freelist_count ?? 0
    return {
      mainBytes: sizes.main,
      walBytes: sizes.wal,
      shmBytes: sizes.shm,
      pageCount: pages,
      pageSize: size,
      freelistPages: freePages,
      freeBytes: freePages * size,
      eventRows: events?.n ?? 0,
      estimatedSupersededRows: superseded,
      autoVacuum: autoVacuum?.auto_vacuum ?? 0,
      journalMode: journal?.journal_mode ?? "",
      last: row?.last_run_at
        ? {
            at: row.last_run_at,
            status: (row.last_status ?? "ok") as "ok" | "partial" | "error",
            durationMs: row.last_duration_ms ?? null,
            rowsRemoved: row.last_rows_removed ?? null,
            error: row.last_error ?? null,
            vacuumAt: row.vacuum_at ?? null,
            vacuumDurationMs: row.vacuum_duration_ms ?? null,
          }
        : null,
      lease: row && row.expires_at > now ? { owner: row.owner, expiresAt: row.expires_at } : null,
      vacuumRecommended: pages > 0 ? freePages / pages >= 0.25 : false,
      busyErrors: row?.busy_count ?? 0,
    } satisfies Status
  })
}

function readLease(db: Database) {
  return db
    .select()
    .from(DbUpkeepTable)
    .where(eq(DbUpkeepTable.id, 1))
    .get()
    .pipe(Effect.orElseSucceed(() => undefined))
}

function acquire(db: Database, owner: string, now: number, ttlMs: number) {
  return db
    .transaction(
      () =>
        Effect.gen(function* () {
          const row = yield* readLease(db)
          if (row && row.expires_at > now) return false
          yield* db
            .insert(DbUpkeepTable)
            .values({ id: 1, owner, expires_at: now + ttlMs, heartbeat_at: now })
            .onConflictDoUpdate({
              target: DbUpkeepTable.id,
              set: { owner, expires_at: now + ttlMs, heartbeat_at: now },
            })
            .run()
          return true
        }),
      { behavior: "immediate" },
    )
    .pipe(Effect.orDie)
}

function heartbeat(db: Database, owner: string, now: number, ttlMs: number) {
  return Effect.gen(function* () {
    yield* db
      .update(DbUpkeepTable)
      .set({ expires_at: now + ttlMs, heartbeat_at: now })
      .where(and(eq(DbUpkeepTable.id, 1), eq(DbUpkeepTable.owner, owner)))
      .run()
    const row = yield* db.get<{ n: number }>(sql`SELECT changes() AS n`)
    return (row?.n ?? 0) > 0
  })
}

function release(
  db: Database,
  owner: string,
  input: {
    now: number
    status: "ok" | "partial" | "error"
    durationMs: number
    rowsRemoved: number
    error?: string
    vacuumAt?: number
    vacuumDurationMs?: number
    busyDelta?: number
  },
) {
  return db
    .update(DbUpkeepTable)
    .set({
      expires_at: 0,
      last_run_at: input.now,
      last_status: input.status,
      last_duration_ms: input.durationMs,
      last_rows_removed: input.rowsRemoved,
      last_error: input.error ?? null,
      ...(input.busyDelta ? { busy_count: sql`${DbUpkeepTable.busy_count} + ${input.busyDelta}` } : {}),
      ...(input.vacuumAt === undefined ? {} : { vacuum_at: input.vacuumAt }),
      ...(input.vacuumDurationMs === undefined ? {} : { vacuum_duration_ms: input.vacuumDurationMs }),
    })
    .where(and(eq(DbUpkeepTable.id, 1), eq(DbUpkeepTable.owner, owner)))
    .run()
    .pipe(Effect.orDie)
}

function checkpoint(db: Database) {
  return db
    .get<{ busy: number; log: number }>(sql`PRAGMA wal_checkpoint(PASSIVE)`)
    .pipe(Effect.orElseSucceed(() => ({ busy: 0, log: 0 })))
}

function seqMismatches(db: Database) {
  // Keeping the newest row per entity always keeps each aggregate's highest seq,
  // so this must stay zero. It is measured, never repaired silently.
  return db
    .get<{ n: number }>(
      sql.raw(`
        SELECT COUNT(*) AS n FROM event_sequence s
        WHERE s.seq <> (SELECT MAX(e.seq) FROM event e WHERE e.aggregate_id = s.aggregate_id)`),
    )
    .pipe(Effect.orElseSucceed(() => ({ n: 0 })))
}

function runningTurns(db: Database) {
  return db
    .get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM session_run_state WHERE status = 'running'`)
    .pipe(Effect.orElseSucceed(() => ({ n: 0 })))
}

export function optimizeHistoryFts(db: Database) {
  return db.run(sql.raw(`INSERT INTO history_fts_idx(history_fts_idx) VALUES('optimize')`)).pipe(Effect.ignore)
}

// A cycle only starts when no turn is running anywhere and the newest session
// update is older than the idle window. This is stricter than the per-session
// gate inside the victim query, and it is the "never inside a turn" rule.
export function idle(db: Database, idleMs: number, now = Date.now()) {
  return Effect.gen(function* () {
    const running = yield* runningTurns(db)
    const last = yield* db
      .get<{ last: number | null }>(sql`SELECT MAX(time_updated) AS last FROM session`)
      .pipe(Effect.orElseSucceed(() => ({ last: null })))
    const lastUpdate = last?.last ?? 0
    return {
      idle: (running?.n ?? 0) === 0 && now - lastUpdate >= idleMs,
      running: running?.n ?? 0,
      lastUpdate,
    }
  })
}

export function vacuum(
  db: Database,
  input: { filename: string; force?: boolean; now?: number },
): Effect.Effect<VacuumResult> {
  return Effect.gen(function* () {
    const now = input.now ?? Date.now()
    const before = bytes(input.filename)
    const page = yield* db.get<{ page_count: number }>(sql`PRAGMA page_count`).pipe(
      Effect.orElseSucceed(() => ({ page_count: 0 })),
    )
    const free = yield* db.get<{ freelist_count: number }>(sql`PRAGMA freelist_count`).pipe(
      Effect.orElseSucceed(() => ({ freelist_count: 0 })),
    )
    const running = yield* runningTurns(db)
    const result: VacuumResult = {
      ran: false,
      beforeBytes: before.main,
      afterBytes: before.main,
      beforeFreePages: free?.freelist_count ?? 0,
      afterFreePages: free?.freelist_count ?? 0,
    }
    if (!input.force && (running?.n ?? 0) > 0)
      return { ...result, reason: `${running?.n ?? 0} running turn(s); stop them or pass --force` }
    const need = before.main * 2
    const freeDisk = freeDiskBytes(input.filename)
    if (freeDisk < need)
      return { ...result, reason: `free disk ${freeDisk} bytes below 2x file size (${need})` }

    yield* checkpoint(db)
    const started = Date.now()
    yield* db.run(sql.raw(`VACUUM`)).pipe(Effect.orDie)
    const durationMs = Date.now() - started
    yield* checkpoint(db)
    const afterFree = yield* db.get<{ freelist_count: number }>(sql`PRAGMA freelist_count`).pipe(
      Effect.orElseSucceed(() => ({ freelist_count: 0 })),
    )
    const after = bytes(input.filename)
    yield* db
      .update(DbUpkeepTable)
      .set({ vacuum_at: now, vacuum_duration_ms: durationMs })
      .where(eq(DbUpkeepTable.id, 1))
      .run()
      .pipe(Effect.ignore)
    return {
      ran: true,
      durationMs,
      beforeBytes: before.main,
      afterBytes: after.main,
      beforeFreePages: free?.freelist_count ?? 0,
      afterFreePages: afterFree?.freelist_count ?? 0,
    }
  })
}

export function runCycle(
  db: Database,
  input: { filename: string; options?: Partial<Options>; owner?: string; now?: number },
): Effect.Effect<CycleResult> {
  const options = { ...DEFAULTS, ...input.options }
  const owner = input.owner ?? `upkeep-${process.pid}-${Math.random().toString(36).slice(2)}`
  return Effect.gen(function* () {
    const busyStart = busyErrors()
    const started = Date.now()
    const before = bytes(input.filename)
    const skipped = (reason: string): CycleResult => ({
      status: "skipped",
      reason,
      rowsRemoved: 0,
      batches: 0,
      maxBatchMs: 0,
      durationMs: Date.now() - started,
      bytesBefore: before.main,
      bytesAfter: before.main,
      seqMismatch: 0,
    })
    if (before.main < options.minSizeBytes) return skipped("below size threshold")
    if (!(yield* acquire(db, owner, started, LEASE_TTL_MS))) return skipped("lease held by another process")

    const cycle = Effect.gen(function* () {
      yield* db.run(sql.raw(`PRAGMA temp_store = MEMORY`)).pipe(Effect.ignore)
      yield* db.run(sql.raw(`DROP TABLE IF EXISTS temp.upkeep_victims`)).pipe(Effect.ignore)
      yield* db.run(sql.raw(`CREATE TEMP TABLE upkeep_victims (rid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE)`))
      yield* db.run(sql.raw(`INSERT INTO temp.upkeep_victims (id) ${victimSelect(options.idleMs, Date.now())}`))
      const total = (yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM temp.upkeep_victims`))?.n ?? 0
      const deadline = Date.now() + options.cycleBudgetMs
      let rowsRemoved = 0
      let batches = 0
      let maxBatchMs = 0
      let leaseLost = false

      while (rowsRemoved < total && Date.now() < deadline) {
        const batchStart = Date.now()
        const removed = yield* db
          .transaction(
            () =>
              Effect.gen(function* () {
                const head = yield* db.get<{ max_rid: number | null }>(
                  sql.raw(
                    `SELECT MAX(rid) AS max_rid FROM (SELECT rid FROM temp.upkeep_victims ORDER BY rid LIMIT ${Math.max(1, Math.floor(options.batchSize))})`,
                  ),
                )
                const maxRid = head?.max_rid
                if (maxRid == null) return 0
                yield* db.run(
                  sql.raw(
                    `DELETE FROM event WHERE id IN (SELECT id FROM temp.upkeep_victims WHERE rid <= ${maxRid})`,
                  ),
                )
                const changed = yield* db.get<{ n: number }>(sql`SELECT changes() AS n`)
                yield* db.run(sql.raw(`DELETE FROM temp.upkeep_victims WHERE rid <= ${maxRid}`))
                return changed?.n ?? 0
              }),
            { behavior: "immediate" },
          )
          .pipe(Effect.orDie)
        rowsRemoved += removed
        batches++
        maxBatchMs = Math.max(maxBatchMs, Date.now() - batchStart)
        yield* checkpoint(db)
        // The sleep and the checkpoint stay outside the transaction: the write
        // lock is released at transaction end, never held across the pause.
        leaseLost = !(yield* heartbeat(db, owner, Date.now(), LEASE_TTL_MS))
        if (leaseLost) break
        yield* Effect.sleep(Duration.millis(10))
      }
      yield* db.run(sql.raw(`DROP TABLE IF EXISTS temp.upkeep_victims`)).pipe(Effect.ignore)
      const seqMismatch = (yield* seqMismatches(db))?.n ?? 0
      return { rowsRemoved, batches, maxBatchMs, leaseLost, seqMismatch, total }
    })

    const outcome = yield* cycle.pipe(
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          yield* release(db, owner, {
            now: Date.now(),
            status: "error",
            durationMs: Date.now() - started,
            rowsRemoved: 0,
            error: String(cause).slice(0, 500),
            busyDelta: busyErrors() - busyStart,
          })
          return undefined
        }),
      ),
    )
    if (!outcome) {
      const after = bytes(input.filename)
      return {
        status: "error",
        reason: "cycle failed",
        rowsRemoved: 0,
        batches: 0,
        maxBatchMs: 0,
        durationMs: Date.now() - started,
        bytesBefore: before.main,
        bytesAfter: after.main,
        seqMismatch: 0,
      } satisfies CycleResult
    }

    let vacuumResult: VacuumResult | undefined
    if (options.vacuum === "auto" && outcome.rowsRemoved > 0) {
      const pages = yield* db.get<{ page_count: number }>(sql`PRAGMA page_count`).pipe(
        Effect.orElseSucceed(() => ({ page_count: 0 })),
      )
      const freePages = yield* db.get<{ freelist_count: number }>(sql`PRAGMA freelist_count`).pipe(
        Effect.orElseSucceed(() => ({ freelist_count: 0 })),
      )
      const ratio = (pages?.page_count ?? 0) > 0 ? (freePages?.freelist_count ?? 0) / (pages?.page_count ?? 1) : 0
      if (ratio >= 0.25) vacuumResult = yield* vacuum(db, { filename: input.filename })
    }

    const after = bytes(input.filename)
    const status = outcome.leaseLost ? "error" : outcome.rowsRemoved < outcome.total ? "partial" : "ok"
    yield* release(db, owner, {
      now: Date.now(),
      status,
      durationMs: Date.now() - started,
      rowsRemoved: outcome.rowsRemoved,
      busyDelta: busyErrors() - busyStart,
      ...(vacuumResult?.ran ? { vacuumAt: Date.now(), vacuumDurationMs: vacuumResult.durationMs } : {}),
      ...(outcome.leaseLost ? { error: "lease lost during cycle" } : {}),
    })
    return {
      status,
      reason: outcome.leaseLost
        ? "lease lost"
        : outcome.rowsRemoved < outcome.total
          ? "cycle budget reached"
          : undefined,
      rowsRemoved: outcome.rowsRemoved,
      batches: outcome.batches,
      maxBatchMs: outcome.maxBatchMs,
      durationMs: Date.now() - started,
      bytesBefore: before.main,
      bytesAfter: after.main,
      seqMismatch: outcome.seqMismatch,
      vacuum: vacuumResult,
    } satisfies CycleResult
  })
}
