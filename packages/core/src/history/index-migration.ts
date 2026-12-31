// Ported from MiMo v0.1.16 history/migration-batch.ts:52-127 and
// history/migration.ts:17-69. Rebuilds history_fts.body_idx with Han isolation
// in bounded, resumable batches, then recreates the FTS index in one finalize
// step. The index is external-content, so the column change needs DROP/CREATE
// plus ('rebuild'), never ALTER.
import { and, asc, eq, gt, lte, sql } from "drizzle-orm"
import { Database } from "../storage"

// Fork addition: a part of a cold-storage session is missing from the live
// table on purpose; its history index row stays.
function coldPart(tx: Pick<Database.TxOrDb, "get">, partID: string) {
  try {
    return (
      tx.get(
        sql`SELECT 1 AS ok FROM history_fts h JOIN archive_catalog c ON c.session_id = h.session_id
            WHERE h.part_id = ${partID} AND c.state IN ('moving', 'cold', 'restoring')`,
      ) != null
    )
  } catch {
    return false
  }
}
import type { MessageV2 } from "../session/message-v2"
import type { PartID } from "../session/schema"
import { MessageTable, PartTable } from "../session/session.sql"
import { HistoryFtsTable, HistoryIndexMigrationTable as State } from "./fts.sql"
import { extract, DEFAULT_KINDS } from "./extract"
import { basePartId } from "./chunk"
import { deleteHistoryRows, upsertHistoryBody } from "./chunk-write"
import { Log } from "../util"
import { Flag } from "../flag/flag"

const log = Log.create({ service: "history.index-migration" })

export const MIGRATION_VERSION = 1
const BATCH = 32
const BUDGET_MS = 8
const QUICK_ATTEMPTS = 5
const SLOW_RETRY_MS = 120_000
const MAX_ATTEMPTS = QUICK_ATTEMPTS + 3

type Db = ReturnType<typeof Database.Client>

const DROP_FTS_TRIGGERS = [
  "DROP TRIGGER IF EXISTS history_fts_ai",
  "DROP TRIGGER IF EXISTS history_fts_ad",
  "DROP TRIGGER IF EXISTS history_fts_au",
]

const CREATE_FTS_TRIGGERS = [
  `CREATE TRIGGER history_fts_ai AFTER INSERT ON history_fts BEGIN
    INSERT INTO history_fts_idx(rowid, body_idx) VALUES (NEW.rowid, CASE WHEN NEW.body_idx = '' THEN NEW.body ELSE NEW.body_idx END);
  END`,
  `CREATE TRIGGER history_fts_ad AFTER DELETE ON history_fts BEGIN
    INSERT INTO history_fts_idx(history_fts_idx, rowid, body_idx) VALUES('delete', OLD.rowid, CASE WHEN OLD.body_idx = '' THEN OLD.body ELSE OLD.body_idx END);
  END`,
  `CREATE TRIGGER history_fts_au AFTER UPDATE ON history_fts BEGIN
    INSERT INTO history_fts_idx(history_fts_idx, rowid, body_idx) VALUES('delete', OLD.rowid, CASE WHEN OLD.body_idx = '' THEN OLD.body ELSE OLD.body_idx END);
    INSERT INTO history_fts_idx(rowid, body_idx) VALUES (NEW.rowid, CASE WHEN NEW.body_idx = '' THEN NEW.body ELSE NEW.body_idx END);
  END`,
]

function rawExec(tx: { run: (query: ReturnType<typeof sql.raw>) => unknown }, statements: readonly string[]) {
  for (const text of statements) tx.run(sql.raw(text))
}

/** One bounded, atomic batch. Other processes reread the cursor under the lock. */
// Ported from MiMo v0.1.16 history/migration-batch.ts, which opens a raw transaction;
// route it through the legacy storage wrapper so write-hold and busy retry logs name this call site.
function migrateIndexBatchIn(tx: Database.TxOrDb, started: number) {
  let state = tx.select().from(State).where(eq(State.version, MIGRATION_VERSION)).get()
  if (!state) {
    const ftsEnd = tx.get<{ n: number }>(sql`SELECT COALESCE(MAX(rowid), 0) AS n FROM history_fts`)!.n
    tx.insert(State)
      .values({ version: MIGRATION_VERSION, phase: "clean", cursor: 0, fts_end: ftsEnd, part_end: 0 })
      .run()
    state = tx.select().from(State).where(eq(State.version, MIGRATION_VERSION)).get()!
  }
  if (state.phase === "done") return false

  if (state.phase === "finalize") {
    rawExec(tx, DROP_FTS_TRIGGERS)
    rawExec(tx, ["DROP TABLE IF EXISTS history_fts_idx"])
    rawExec(tx, [
      `CREATE VIRTUAL TABLE history_fts_idx USING fts5(
            body_idx,
            content='history_fts',
            content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 1'
          )`,
    ])
    rawExec(tx, [`INSERT INTO history_fts_idx(history_fts_idx) VALUES('rebuild')`])
    rawExec(tx, CREATE_FTS_TRIGGERS)
    tx.update(State).set({ phase: "done" }).where(eq(State.version, MIGRATION_VERSION)).run()
    return false
  }

  // clean/repair do not maintain the FTS triggers: deleting from an empty
  // external-content index before the rebuild is undefined behavior.
  rawExec(tx, DROP_FTS_TRIGGERS)
  const rowid = sql<number>`history_fts.rowid`

  if (state.phase === "clean") {
    const rows = tx
      .select({ rowid, id: HistoryFtsTable.part_id })
      .from(HistoryFtsTable)
      .where(and(gt(rowid, state.cursor), lte(rowid, state.fts_end)))
      .orderBy(asc(rowid))
      .limit(BATCH)
      .all()
    let cursor = state.cursor
    for (const row of rows) {
      if (cursor !== state.cursor && performance.now() - started >= BUDGET_MS) break
      cursor = row.rowid
      const base = basePartId(row.id)
      if (base !== row.id) {
        deleteHistoryRows(tx, base)
        continue
      }
      const part = tx
        .select({ id: PartTable.id })
        .from(PartTable)
        .where(eq(PartTable.id, base as PartID))
        .get()
      // Fork addition: a part of a cold-storage session is not an orphan.
      if (!part && !coldPart(tx, base)) deleteHistoryRows(tx, base)
    }
    if (!rows.length) {
      tx.update(State).set({ phase: "repair", cursor: 0 }).where(eq(State.version, MIGRATION_VERSION)).run()
      return true
    }
    tx.update(State).set({ cursor }).where(eq(State.version, MIGRATION_VERSION)).run()
    if (cursor >= state.fts_end) {
      tx.update(State).set({ phase: "repair", cursor: 0 }).where(eq(State.version, MIGRATION_VERSION)).run()
    }
    return true
  }

  // repair: re-extract every indexed row so body_idx is Han-isolated.
  const rows = tx
    .select({
      rowid,
      id: HistoryFtsTable.part_id,
      session_id: HistoryFtsTable.session_id,
      message_id: HistoryFtsTable.message_id,
      project_id: HistoryFtsTable.project_id,
      kind: HistoryFtsTable.kind,
      time_created: HistoryFtsTable.time_created,
    })
    .from(HistoryFtsTable)
    .where(and(gt(rowid, state.cursor), lte(rowid, state.fts_end)))
    .orderBy(asc(rowid))
    .limit(BATCH)
    .all()
  let cursor = state.cursor
  for (const row of rows) {
    if (cursor !== state.cursor && performance.now() - started >= BUDGET_MS) break
    cursor = row.rowid
    const partRow = tx
      .select()
      .from(PartTable)
      .where(eq(PartTable.id, row.id as PartID))
      .get()
    if (!partRow) {
      // Fork addition: keep the index row of a cold-storage part.
      if (!coldPart(tx, row.id)) deleteHistoryRows(tx, row.id)
      continue
    }
    const msg = tx
      .select({ data: MessageTable.data })
      .from(MessageTable)
      .where(eq(MessageTable.id, partRow.message_id))
      .get()
    const role: "user" | "assistant" =
      (msg?.data as { role?: string } | undefined)?.role === "user" ? "user" : "assistant"
    const part = {
      id: partRow.id,
      sessionID: partRow.session_id,
      messageID: partRow.message_id,
      ...(partRow.data as object),
    } as MessageV2.Part
    const extracted = extract(part, role, new Set([...DEFAULT_KINDS, "tool_output", "reasoning"]))
    if (!extracted) {
      deleteHistoryRows(tx, row.id)
      continue
    }
    upsertHistoryBody(tx, {
      part_id: row.id,
      session_id: row.session_id,
      message_id: row.message_id,
      project_id: row.project_id,
      kind: extracted.kind,
      tool_name: extracted.tool_name,
      body: extracted.body,
      body_idx: extracted.body_idx,
      time_created: row.time_created ?? 0,
    })
  }
  if (!rows.length) {
    tx.update(State).set({ phase: "finalize", cursor: 0 }).where(eq(State.version, MIGRATION_VERSION)).run()
    return true
  }
  tx.update(State).set({ cursor }).where(eq(State.version, MIGRATION_VERSION)).run()
  if (cursor >= state.fts_end) {
    tx.update(State).set({ phase: "finalize", cursor: 0 }).where(eq(State.version, MIGRATION_VERSION)).run()
  }
  return true
}

export function migrateIndexBatch(_db: Db) {
  const started = performance.now()
  return Database.transaction((tx) => migrateIndexBatchIn(tx, started), {
    behavior: "immediate",
    label: "history.index-migration",
  })
}

// Async legacy variant so the busy retry yields to the event loop while
// Keeping's whole-transaction retry.
export function migrateIndexBatchAsync(_db: Db) {
  const started = performance.now()
  return Database.transactionAsync((tx) => migrateIndexBatchIn(tx, started), {
    behavior: "immediate",
    label: "history.index-migration",
  })
}

const jobs = new WeakMap<Db, AbortController>()

type Timing = {
  startDelayMs?: number
  quickDelayMs?: number
  slowDelayMs?: number
  maxAttempts?: number
}

/** Duty-cycle scheduler: <=5% of wall time, resumable across processes. */
export function startIndexMigration(db: Db, timing: Timing = {}) {
  if (Flag.HORDECODE_DISABLE_HISTORY_MIGRATION) return
  if (jobs.has(db)) return
  try {
    const state = db.select().from(State).where(eq(State.version, MIGRATION_VERSION)).get()
    if (state?.phase === "done" || state?.phase === "failed") return
  } catch (error) {
    log.warn("index migration unavailable", { error: String(error) })
    return
  }
  const abort = new AbortController()
  jobs.set(db, abort)
  const maxAttempts = timing.maxAttempts ?? MAX_ATTEMPTS
  const clear = () => {
    if (jobs.get(db) === abort) jobs.delete(db)
  }
  const fail = (error: unknown, attempts: number) => {
    log.error("index migration failed", { error: String(error), attempts })
    try {
      db.update(State).set({ phase: "failed" }).where(eq(State.version, MIGRATION_VERSION)).run()
    } catch (markError) {
      log.warn("index migration failed state not recorded", { error: String(markError) })
    }
    clear()
  }
  const run = async (attempt = 0) => {
    if (abort.signal.aborted) {
      clear()
      return
    }
    const started = performance.now()
    try {
      if (await migrateIndexBatchAsync(db)) {
        const elapsed = performance.now() - started
        setTimeout(() => run(0), Math.max(100, Math.ceil(elapsed * 19))).unref()
        return
      }
      clear()
    } catch (error) {
      log.warn("index migration paused", { error: String(error), attempt })
      if (abort.signal.aborted) {
        clear()
        return
      }
      // A closed handle (test teardown, process shutdown) cannot recover; a
      // retry here only leaks timers and logs one warning per backoff.
      if (String(error).includes("closed database")) {
        clear()
        return
      }
      const next = attempt + 1
      if (next >= maxAttempts) {
        fail(error, next)
        return
      }
      const delay =
        attempt < QUICK_ATTEMPTS
          ? (timing.quickDelayMs ?? Math.min(30_000, 1000 * 2 ** attempt))
          : (timing.slowDelayMs ?? SLOW_RETRY_MS)
      setTimeout(() => run(next), delay).unref()
    }
  }
  setTimeout(() => run(0), timing.startDelayMs ?? 1000).unref()
}

export function stopIndexMigration(db: Db) {
  jobs.get(db)?.abort()
  jobs.delete(db)
}
