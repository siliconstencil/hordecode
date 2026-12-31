export * as ColdStorage from "./cold"

// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no cold storage.
//
// Tiers: hot (the live database), cold (<db>-cold/YYYY-MM.db, plain SQLite) and
// sealed (a closed month compressed to YYYY-MM.db.zst). Cold storage moves the
// part rows and the history index rows of long-idle sessions out of the live
// database. The session row and its messages stay hot, so lists keep working;
// archive_catalog (always hot, full-text searchable) names every archived
// session with its title, topics, time range and file, and opening a session
// copies its rows back first (restore on open). Nothing is deleted: rows leave
// the live tables only after an exact column-by-column comparison with the
// committed cold copy, and cold rows that a later edit superseded are kept in
// part_superseded.
//
// Per session the order is copy (cold commit) -> verify -> mark "moving" ->
// delete in bounded batches (each batch re-checks the marker and the session)
// -> mark "cold". Every step is safe to repeat, so a crash at any point is
// resumed by the next cycle or by the next open of the session.
//
// A sealed file is never written again: a session moved after its month was
// sealed goes to the next segment of that month (YYYY-MM.2.db, ...).

import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { statfsSync } from "node:fs"
import { openSqlConn, type SqlConn } from "./sqlconn"
import * as WriterGate from "./writer-gate"
import { ArchiveSeal } from "./seal"
import { ArchiveHost } from "./archive-host"

export const DAY_MS = 24 * 60 * 60 * 1000
export const GB = 1024 * 1024 * 1024
export const LEASE_ID = 2
export const LEASE_TTL_MS = 5 * 60 * 1000
// Schema marker for older binaries: binaries up to 0.1.7 refuse a
// database whose runtime_schema_version.minimum_version is above 3. It is set
// while any session is not fully hot and cleared by `horde db restore all`.
export const GUARD_VERSION = 4
export const BASE_VERSION = 2

export type Options = {
  // Sessions with no update for this many days move to cold storage. 0 disables.
  afterDays: number
  batchRows: number
  batchBytes: number
  budgetMs: number
  pauseMs: number
  dryRun: boolean
  // Require a verified backup before the first move.
  requireBackup: boolean
  // Minimum time between integrity checks of one cold file in this process (0: every pass).
  integrityEveryMs: number
  // Triggers: a pass moves sessions only when one holds, unless force.
  hotSoftBytes: number
  hotHardBytes: number
  minEligibleBytes: number
  minEligibleRatio: number
  historyRowsTrigger: number
  historyP95Ms: number
  // Measured history search p95 of this process, supplied by the caller.
  historyP95?: number
  force: boolean
  // Stop every upkeep write below this much free disk.
  minFreeBytes: number
  // Disk budget for cold + sealed + event archive + backups; 0 = min(20 GB, 10% of disk).
  budgetBytes: number
  // Move rows of history_fts with their session.
  moveHistory: boolean
}

// Lock hold target and minimum gap between write batches. SQLite's default busy
// handler sleeps 1, 2, 5, 10, 15, 20, 25, 25, 25, 50, 50, 100 ms; a waiting writer
// only gets in if the gap is longer than its current sleep step, so batches are
// kept near HOLD_TARGET_MS and each is followed by a gap of at least GAP_MIN_MS
// and at least the batch's own duration (10 ms gaps gave 531 ms).
export const HOLD_TARGET_MS = 40
export const GAP_MIN_MS = 30
// history_fts deletes and inserts also update the FTS5 index (segment merges), so one
// row costs far more lock time than a part row; history batches get their own pacer
// with a smaller ceiling instead of inheriting the step grown on part rows.
export const HISTORY_BATCH_ROWS = 200
export const HISTORY_BATCH_BYTES = 256 * 1024
// Batches slower than this are recorded in the result (kind, rows, bytes, ms).
export const SLOW_BATCH_MS = 60

export const DEFAULTS: Options = {
  afterDays: 30,
  batchRows: 1000,
  batchBytes: 2 * 1024 * 1024,
  budgetMs: 60_000,
  pauseMs: GAP_MIN_MS,
  dryRun: false,
  requireBackup: true,
  integrityEveryMs: DAY_MS,
  hotSoftBytes: 4 * GB,
  hotHardBytes: 8 * GB,
  minEligibleBytes: 256 * 1024 * 1024,
  minEligibleRatio: 0.15,
  historyRowsTrigger: 1_000_000,
  historyP95Ms: 150,
  force: false,
  minFreeBytes: GB,
  budgetBytes: 0,
  moveHistory: true,
}

export type Config = {
  cold_after_days?: number
  cold_batch_rows?: number
  cold_batch_bytes?: number
  cold_dry_run?: boolean
  cold_require_backup?: boolean
  cold_notice?: boolean
  cycle_budget_ms?: number
  hot_soft_bytes?: number
  hot_hard_bytes?: number
  cold_min_eligible_bytes?: number
  cold_min_eligible_ratio?: number
  history_rows_trigger?: number
  history_p95_ms?: number
  min_free_bytes?: number
  archive_budget_bytes?: number
  seal_after_days?: number
  backup_auto?: boolean
  backup_keep?: number
}

export function fromConfig(config: Config | undefined) {
  const int = (value: number | undefined, fallback: number, min: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= min ? Math.floor(value) : fallback
  const ratio = config?.cold_min_eligible_ratio
  return {
    notice: config?.cold_notice !== false,
    sealAfterDays: int(config?.seal_after_days, 7, 0),
    backupAuto: config?.backup_auto !== false,
    backupKeep: int(config?.backup_keep, 2, 1),
    options: {
      afterDays: int(config?.cold_after_days, DEFAULTS.afterDays, 0),
      batchRows: Math.min(int(config?.cold_batch_rows, DEFAULTS.batchRows, 1), 10_000),
      batchBytes: int(config?.cold_batch_bytes, DEFAULTS.batchBytes, 4096),
      budgetMs: int(config?.cycle_budget_ms, DEFAULTS.budgetMs, 1),
      pauseMs: DEFAULTS.pauseMs,
      dryRun: config?.cold_dry_run === true,
      requireBackup: config?.cold_require_backup !== false,
      integrityEveryMs: DEFAULTS.integrityEveryMs,
      hotSoftBytes: int(config?.hot_soft_bytes, DEFAULTS.hotSoftBytes, 0),
      hotHardBytes: int(config?.hot_hard_bytes, DEFAULTS.hotHardBytes, 0),
      minEligibleBytes: int(config?.cold_min_eligible_bytes, DEFAULTS.minEligibleBytes, 0),
      minEligibleRatio:
        typeof ratio === "number" && Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? ratio : DEFAULTS.minEligibleRatio,
      historyRowsTrigger: int(config?.history_rows_trigger, DEFAULTS.historyRowsTrigger, 0),
      historyP95Ms: int(config?.history_p95_ms, DEFAULTS.historyP95Ms, 0),
      force: false,
      minFreeBytes: int(config?.min_free_bytes, DEFAULTS.minFreeBytes, 0),
      budgetBytes: int(config?.archive_budget_bytes, DEFAULTS.budgetBytes, 0),
      moveHistory: true,
    } satisfies Options,
  }
}

export function coldDir(filename: string) {
  const base = filename.endsWith(".db") ? filename.slice(0, -3) : filename
  return `${base}-cold`
}

export function cacheDir(filename: string) {
  return path.join(coldDir(filename), "cache")
}

export function monthKey(time: number) {
  const date = new Date(time)
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`
}

const SEGMENT = /^(\d{4})-(\d{2})(?:\.(\d+))?\.db(\.zst)?$/

export function parseSegment(name: string) {
  const match = SEGMENT.exec(path.basename(name))
  if (!match) return undefined
  return { year: Number(match[1]), month: Number(match[2]), segment: Number(match[3] ?? 1), sealed: match[4] === ".zst" }
}

export function isSealed(name: string) {
  return name.endsWith(".zst")
}

// The first segment of the session's month that is not sealed. A sealed file is
// immutable; later moves of that month go to YYYY-MM.2.db and so on.
export function monthFile(filename: string, time: number) {
  const dir = coldDir(filename)
  const month = monthKey(time)
  for (let segment = 1; ; segment++) {
    const name = segment === 1 ? `${month}.db` : `${month}.${segment}.db`
    if (!fs.existsSync(path.join(dir, `${name}.zst`))) return path.join(dir, name)
  }
}

// The marker stores the cold file name only; it is resolved against the cold
// directory of the database in use, so a copied or moved data directory reads
// its own cold files and never the original's.
export function resolveColdFile(filename: string, stored: string) {
  return path.join(coldDir(filename), path.basename(stored))
}

export function backupRecordPath(filename: string) {
  return path.join(coldDir(filename), "backup.json")
}

export function catalogMirrorPath(filename: string) {
  return path.join(coldDir(filename), "catalog.json")
}

const COLS = "id, message_id, session_id, time_created, time_updated, data"
const SAME = (a: string, b: string) =>
  `${a}.id = ${b}.id AND ${a}.message_id = ${b}.message_id AND ${a}.session_id = ${b}.session_id AND ${a}.time_created = ${b}.time_created AND ${a}.time_updated = ${b}.time_updated AND ${a}.data = ${b}.data`
const HCOLS = "part_id, session_id, message_id, project_id, kind, tool_name, body, time_created, body_idx"
const HSAME = (a: string, b: string) =>
  `${a}.part_id = ${b}.part_id AND ${a}.session_id = ${b}.session_id AND ${a}.message_id = ${b}.message_id AND ${a}.project_id = ${b}.project_id AND ${a}.kind = ${b}.kind AND ${a}.tool_name IS ${b}.tool_name AND ${a}.body = ${b}.body AND ${a}.time_created = ${b}.time_created AND ${a}.body_idx = ${b}.body_idx`

const COLD_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS cold.part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, moved_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS cold.cold_part_session_idx ON part (session_id, id)`,
  `CREATE TABLE IF NOT EXISTS cold.part_superseded (rid INTEGER PRIMARY KEY, id TEXT NOT NULL, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL, superseded_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS cold.cold_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // History index rows of the moved sessions, with their own full-text index so a
  // deep search reads the month file without restoring anything.
  `CREATE TABLE IF NOT EXISTS cold.history (part_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, message_id TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL, tool_name TEXT, body TEXT NOT NULL, time_created INTEGER NOT NULL, body_idx TEXT DEFAULT '' NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS cold.cold_history_session_idx ON history (session_id, part_id)`,
  `CREATE VIRTUAL TABLE IF NOT EXISTS cold.history_idx USING fts5(body_idx, content='history', content_rowid='rowid')`,
  `CREATE TRIGGER IF NOT EXISTS cold.history_ai AFTER INSERT ON history BEGIN
    INSERT INTO history_idx(rowid, body_idx) VALUES (NEW.rowid, CASE WHEN NEW.body_idx = '' THEN NEW.body ELSE NEW.body_idx END);
  END`,
  `CREATE TRIGGER IF NOT EXISTS cold.history_ad AFTER DELETE ON history BEGIN
    INSERT INTO history_idx(history_idx, rowid, body_idx) VALUES ('delete', OLD.rowid, CASE WHEN OLD.body_idx = '' THEN OLD.body ELSE OLD.body_idx END);
  END`,
  `CREATE TRIGGER IF NOT EXISTS cold.history_au AFTER UPDATE ON history BEGIN
    INSERT INTO history_idx(history_idx, rowid, body_idx) VALUES ('delete', OLD.rowid, CASE WHEN OLD.body_idx = '' THEN OLD.body ELSE OLD.body_idx END);
    INSERT INTO history_idx(rowid, body_idx) VALUES (NEW.rowid, CASE WHEN NEW.body_idx = '' THEN NEW.body ELSE NEW.body_idx END);
  END`,
]

export type Marker = {
  id: string
  kind: string
  session_id: string
  file: string
  sealed: number
  state: "moving" | "cold" | "restoring" | "hot"
  part_rows: number
  part_bytes: number
  history_rows: number
  hash: string | null
  session_time_updated: number
  project_id: string | null
  directory: string | null
  parent_id: string | null
  title: string
  topics: string
  time_from: number | null
  time_to: number | null
  moved_at: number | null
  restored_at: number | null
}

class Conn {
  attached: string | undefined
  constructor(
    readonly db: SqlConn,
    readonly filename: string,
  ) {}

  static open(filename: string, busyMs: number) {
    const db = openSqlConn(filename)
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(busyMs))}`)
    db.exec("PRAGMA foreign_keys = ON")
    return new Conn(db, filename)
  }

  attach(file: string, options?: { readonly?: boolean }) {
    if (this.attached === file) return
    if (this.attached) this.db.exec("DETACH DATABASE cold")
    this.attached = undefined
    if (options?.readonly) {
      // Read paths (sealed cache copies, deep search) never create schema in the file.
      this.db.exec(`ATTACH DATABASE '${file.replaceAll("'", "''")}' AS cold`)
      this.attached = file
      return
    }
    if (isSealed(file)) throw new Error(`sealed file is read only: ${file}`)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    this.db.exec(`ATTACH DATABASE '${file.replaceAll("'", "''")}' AS cold`)
    this.attached = file
    this.db.exec("PRAGMA cold.synchronous = FULL")
    for (const statement of COLD_SCHEMA) this.db.exec(statement)
    try {
      fs.chmodSync(file, 0o600)
    } catch {}
  }

  detach() {
    if (!this.attached) return
    try {
      this.db.exec("DETACH DATABASE cold")
    } catch {}
    this.attached = undefined
  }

  // Write transactions on the live file park in-process legacy writers at the
  // writer gate instead of letting them spin in SQLite's busy handler.
  immediate<T>(body: () => T): T {
    WriterGate.enter()
    try {
      this.db.exec("BEGIN IMMEDIATE")
      try {
        const result = body()
        this.db.exec("COMMIT")
        return result
      } catch (error) {
        try {
          this.db.exec("ROLLBACK")
        } catch {}
        throw error
      }
    } finally {
      WriterGate.exit()
    }
  }

  // A deferred transaction that writes only to the attached cold file.
  coldTx<T>(body: () => T): T {
    this.db.exec("BEGIN")
    try {
      const result = body()
      this.db.exec("COMMIT")
      return result
    } catch (error) {
      try {
        this.db.exec("ROLLBACK")
      } catch {}
      throw error
    }
  }

  close() {
    try {
      this.db.close()
    } catch {}
  }
}

function hasTable(db: SqlConn, name: string, schema = "main") {
  return db.get(`SELECT 1 AS ok FROM ${schema}.sqlite_master WHERE type = 'table' AND name = ?`, name) !== undefined
}

function hasColdTable(db: SqlConn) {
  return hasTable(db, "archive_catalog")
}

function hasHistory(db: SqlConn) {
  return hasTable(db, "history_fts")
}

function marker(db: SqlConn, sessionID: string) {
  return db.get<Marker>(`SELECT * FROM archive_catalog WHERE session_id = ?`, sessionID)
}

// D5 downgrade guard. Runs inside the caller's write transaction.
function setGuard(db: SqlConn) {
  if (!hasTable(db, "runtime_schema_version")) return
  db.run(`UPDATE runtime_schema_version SET minimum_version = ? WHERE id = 1 AND minimum_version < ?`, GUARD_VERSION, GUARD_VERSION)
}

function clearGuardIfHot(db: SqlConn) {
  if (!hasTable(db, "runtime_schema_version")) return
  const left = db.get(`SELECT 1 AS ok FROM archive_catalog WHERE kind = 'cold-session' AND state <> 'hot' LIMIT 1`)
  if (left) return
  db.run(`UPDATE runtime_schema_version SET minimum_version = ? WHERE id = 1 AND minimum_version = ?`, BASE_VERSION, GUARD_VERSION)
}

export function guardVersion(filename: string) {
  if (filename === ":memory:" || !fs.existsSync(filename)) return undefined
  const db = openSqlConn(filename, { readonly: true })
  try {
    if (!hasTable(db, "runtime_schema_version")) return undefined
    return db.get<{ minimum_version: number }>(`SELECT minimum_version FROM runtime_schema_version WHERE id = 1`)?.minimum_version
  } catch {
    return undefined
  } finally {
    db.close()
  }
}

const lastIntegrity = new Map<string, number>()

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// The maintenance connection waits at most MOVER_BUSY_MS inside SQLite (the JS
// thread is blocked for that long at worst), then yields and retries, so a
// foreground writer committing every few milliseconds never fails the pass.
const MOVER_BUSY_MS = 100
const BUSY_ATTEMPTS = 50
const BUSY_PAUSE_MS = 100

function isBusy(error: unknown) {
  return /SQLITE_BUSY|database is locked|database table is locked/i.test(String(error))
}

async function busyRetry<T>(body: () => T): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return body()
    } catch (error) {
      if (!isBusy(error) || attempt >= BUSY_ATTEMPTS) throw error
      await sleep(BUSY_PAUSE_MS)
    }
  }
}

// Adapts the batch size to the measured lock hold and sets the gap after it.
export class Pacer {
  rows: number
  bytes: number
  last = 0
  constructor(
    readonly maxRows: number,
    readonly maxBytes: number,
    readonly gapMin = GAP_MIN_MS,
    readonly target = HOLD_TARGET_MS,
  ) {
    this.rows = maxRows
    this.bytes = maxBytes
  }
  record(ms: number) {
    this.last = ms
    if (ms > this.target) {
      this.rows = Math.max(16, Math.floor(this.rows / 2))
      this.bytes = Math.max(64 * 1024, Math.floor(this.bytes / 2))
    } else if (ms < this.target / 3) {
      this.rows = Math.min(this.maxRows, Math.ceil(this.rows * 1.5))
      this.bytes = Math.min(this.maxBytes, Math.ceil(this.bytes * 1.5))
    }
  }
  gap() {
    return Math.max(this.gapMin, this.last)
  }
  options(): Pick<Options, "batchRows" | "batchBytes"> {
    return { batchRows: this.rows, batchBytes: this.bytes }
  }
}

// Rows of one session after `after`, cut at batchRows rows or batchBytes bytes
// (at least one row). Read outside any write transaction through the session index.
function nextBatch(
  db: SqlConn,
  table: "main.part" | "cold.part",
  sessionID: string,
  after: string,
  options: Pick<Options, "batchRows" | "batchBytes">,
) {
  const rows = db.all<{ id: string; n: number }>(
    `SELECT id, length(data) AS n FROM ${table} WHERE session_id = ? AND id > ? ORDER BY id LIMIT ?`,
    sessionID,
    after,
    options.batchRows,
  )
  return cut(rows, options)
}

function nextHistoryBatch(
  db: SqlConn,
  table: "main.history_fts" | "cold.history",
  sessionID: string,
  after: string,
  options: Pick<Options, "batchRows" | "batchBytes">,
) {
  const rows = db.all<{ id: string; n: number }>(
    `SELECT part_id AS id, length(body) + length(body_idx) AS n FROM ${table} WHERE session_id = ? AND part_id > ? ORDER BY part_id LIMIT ?`,
    sessionID,
    after,
    // FTS delete triggers make a history row about 3x the cost of a part row.
    Math.max(1, Math.floor(options.batchRows / 3)),
  )
  return cut(rows, { batchBytes: Math.max(4096, Math.floor(options.batchBytes / 3)) })
}

function cut(rows: { id: string; n: number }[], options: Pick<Options, "batchBytes">) {
  if (rows.length === 0) return undefined
  let bytes = 0
  let last = rows[0]!.id
  let count = 0
  for (const row of rows) {
    if (bytes > 0 && bytes + row.n > options.batchBytes) break
    bytes += row.n
    last = row.id
    count++
  }
  return { last, bytes, count }
}

function coldHash(db: SqlConn, sessionID: string) {
  const hash = createHash("sha256")
  let rows = 0
  let bytes = 0
  for (const row of db.iterate<Record<string, string | number>>(
    `SELECT ${COLS} FROM cold.part WHERE session_id = ? ORDER BY id`,
    sessionID,
  )) {
    rows++
    bytes += String(row.data).length
    hash.update(`${row.id}\u0000${row.message_id}\u0000${row.session_id}\u0000${row.time_created}\u0000${row.time_updated}\u0000${row.data}\n`)
  }
  return { rows, bytes, hash: hash.digest("hex") }
}

function coldHistoryCount(db: SqlConn, sessionID: string) {
  if (!hasTable(db, "history", "cold")) return 0
  return db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM cold.history WHERE session_id = ?`, sessionID)?.n ?? 0
}

export type RestoreResult = { restored: boolean; rows: number; historyRows?: number; durationMs: number; state?: string; error?: string }

// Decompressed copies in use by this process (refcount); eviction skips them.
// Another process that holds a copy open keeps reading it after an unlink (POSIX),
// and recently used copies are skipped too (CACHE_RECENT_MS).
const cacheInUse = new Map<string, number>()

function touchCached(cached: string) {
  try {
    const now = new Date()
    fs.utimesSync(cached, now, now)
  } catch {}
  return cached
}

// Exported for tests: hold a cache copy as in use.
export function acquireCached(file: string) {
  cacheInUse.set(file, (cacheInUse.get(file) ?? 0) + 1)
  return () => {
    const left = (cacheInUse.get(file) ?? 1) - 1
    if (left <= 0) cacheInUse.delete(file)
    else cacheInUse.set(file, left)
  }
}

// The readable copy of a marker's file: the raw cold file, or for a sealed month
// a decompressed copy in <cold>/cache checked against the seal record.
async function readableFile(filename: string, stored: string): Promise<string> {
  const file = resolveColdFile(filename, stored)
  if (!isSealed(file)) return file
  const cached = path.join(cacheDir(filename), path.basename(file).slice(0, -4))
  if (fs.existsSync(cached)) return touchCached(cached)
  const record = ArchiveSeal.readSealRecord(file)
  if (!record) throw new Error(`seal record missing or size differs: ${file}`)
  fs.mkdirSync(cacheDir(filename), { recursive: true, mode: 0o700 })
  const tmp = `${cached}.tmp`
  await ArchiveHost.run("decompress", { source: file, target: tmp })
  if ((await ArchiveSeal.sha256File(tmp)) !== record.rawSha256) {
    fs.rmSync(tmp, { force: true })
    throw new Error(`sealed file decodes to a different sha256: ${file}`)
  }
  fs.renameSync(tmp, cached)
  return cached
}

function readableFileSync(filename: string, stored: string): string {
  const file = resolveColdFile(filename, stored)
  if (!isSealed(file)) return file
  const cached = path.join(cacheDir(filename), path.basename(file).slice(0, -4))
  if (fs.existsSync(cached)) return touchCached(cached)
  const record = ArchiveSeal.readSealRecord(file)
  if (!record) throw new Error(`seal record missing or size differs: ${file}`)
  fs.mkdirSync(cacheDir(filename), { recursive: true, mode: 0o700 })
  const tmp = `${cached}.tmp`
  ArchiveSeal.decompressFileSync(file, tmp)
  const hash = createHash("sha256").update(fs.readFileSync(tmp)).digest("hex")
  if (hash !== record.rawSha256) {
    fs.rmSync(tmp, { force: true })
    throw new Error(`sealed file decodes to a different sha256: ${file}`)
  }
  fs.renameSync(tmp, cached)
  return cached
}

// Every failed restore ends here. The marker goes back to cold, so the next open tries again; rows that already came
// back stay (hot rows win). A full disk or a busy database is not a fault of the file: never advise to replace it then.
const NOT_THE_FILE = /is full|no space|not enough|ENOSPC|EDQUOT|locked|busy|EMFILE|ENFILE|EACCES|EPERM|disk I\/O|readonly/i

function restoreFailed(conn: Conn, sessionID: string, file: string, started: number, error: unknown): RestoreResult {
  conn.detach()
  let detail = error instanceof Error ? error.message : String(error)
  try {
    conn.immediate(() =>
      conn.db.run(`UPDATE archive_catalog SET state = 'cold' WHERE session_id = ? AND state = 'restoring'`, sessionID),
    )
  } catch (reset) {
    // The marker stays "restoring"; the next open and the next upkeep run both resume from it.
    detail += `; marker not reset: ${String(reset)}`
  }
  return {
    restored: false,
    rows: 0,
    durationMs: Date.now() - started,
    state: marker(conn.db, sessionID)?.state,
    error:
      NOT_THE_FILE.test(detail)
        ? `${detail}. The archive file ${file} was not changed; open the session again when the cause is gone (disk space, file rights, another running horde).`
        : `the archive file ${file} cannot be used (${detail}). Put a good copy of it back, then open the session again; \`horde db status\` shows the archive.`,
  }
}

// Copy a session's cold parts and history rows back into the live tables. Hot
// rows win (INSERT OR IGNORE): a part written after the move is never overwritten
// by its older cold copy. The marker turns "restoring" first, so a mover still
// deleting this session stops at its next batch. A generator so one body serves
// the synchronous readers (no gaps) and the paced asynchronous restore.
function* restoreSteps(conn: Conn, sessionID: string, now: number, file: string): Generator<number, RestoreResult> {
  const started = Date.now()
  const db = conn.db
  const row = marker(db, sessionID)
  if (!row || row.state === "hot") return { restored: false, rows: 0, durationMs: 0, state: row?.state }
  conn.immediate(() => db.run(`UPDATE archive_catalog SET state = 'restoring' WHERE session_id = ?`, sessionID))
  if (!fs.existsSync(file)) throw new Error("file missing")
  conn.attach(file, { readonly: isSealed(row.file) })
  // The cold copy must be the one the marker recorded: an empty or replaced file
  // never turns the session hot.
  const recorded = coldHash(db, sessionID)
  if (recorded.rows !== row.part_rows || (row.hash && recorded.hash !== row.hash))
    throw new Error(`cold copy differs from the marker (rows ${recorded.rows} vs ${row.part_rows})`)
  const history = hasHistory(db) && hasTable(db, "history", "cold")
  const historyCount = history ? coldHistoryCount(db, sessionID) : 0
  if (history && historyCount !== row.history_rows)
    throw new Error(`cold history differs from the marker (rows ${historyCount} vs ${row.history_rows})`)
  let after = ""
  let rows = 0
  const pacer = new Pacer(DEFAULTS.batchRows, DEFAULTS.batchBytes)
  const historyPacer = new Pacer(HISTORY_BATCH_ROWS, HISTORY_BATCH_BYTES)
  while (true) {
    const next = nextBatch(db, "cold.part", sessionID, after, pacer.options())
    if (!next) break
    const batchStart = Date.now()
    rows += conn.immediate(() =>
      db.run(
        `INSERT OR IGNORE INTO main.part (${COLS}) SELECT ${COLS} FROM cold.part c
         WHERE c.session_id = ? AND c.id > ? AND c.id <= ?
           AND EXISTS (SELECT 1 FROM main.message m WHERE m.id = c.message_id)`,
        sessionID,
        after,
        next.last,
      ),
    )
    pacer.record(Date.now() - batchStart)
    after = next.last
    yield pacer.gap()
  }
  let historyRows = 0
  if (history) {
    after = ""
    while (true) {
      const next = nextHistoryBatch(db, "cold.history", sessionID, after, historyPacer.options())
      if (!next) break
      const batchStart = Date.now()
      historyRows += conn.immediate(() =>
        db.run(
          `INSERT OR IGNORE INTO main.history_fts (${HCOLS}) SELECT ${HCOLS} FROM cold.history c
           WHERE c.session_id = ? AND c.part_id > ? AND c.part_id <= ?
             AND EXISTS (SELECT 1 FROM main.message m WHERE m.id = c.message_id)`,
          sessionID,
          after,
          next.last,
        ),
      )
      historyPacer.record(Date.now() - batchStart)
      after = next.last
      yield historyPacer.gap()
    }
  }
  const missing =
    db.get<{ n: number }>(
      `SELECT COUNT(*) AS n FROM cold.part c WHERE c.session_id = ?
         AND NOT EXISTS (SELECT 1 FROM main.part p WHERE p.id = c.id)
         AND EXISTS (SELECT 1 FROM main.message m WHERE m.id = c.message_id)`,
      sessionID,
    )?.n ?? 0
  const missingHistory = history
    ? (db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM cold.history c WHERE c.session_id = ?
           AND NOT EXISTS (SELECT 1 FROM main.history_fts h WHERE h.part_id = c.part_id)
           AND EXISTS (SELECT 1 FROM main.message m WHERE m.id = c.message_id)`,
        sessionID,
      )?.n ?? 0)
    : 0
  if (missing > 0 || missingHistory > 0)
    return {
      restored: false,
      rows,
      historyRows,
      durationMs: Date.now() - started,
      state: "restoring",
      error: `${missing} part rows and ${missingHistory} history rows not restored`,
    }
  conn.immediate(() => {
    db.run(`UPDATE archive_catalog SET state = 'hot', restored_at = ? WHERE session_id = ? AND state = 'restoring'`, now, sessionID)
    if (hasTable(db, "archive_part")) db.run(`DELETE FROM archive_part WHERE session_id = ?`, sessionID)
    clearGuardIfHot(db)
  })
  conn.detach()
  return { restored: true, rows, historyRows, durationMs: Date.now() - started, state: "hot" }
}

function drive<T>(steps: Generator<number, T>): T {
  while (true) {
    const next = steps.next()
    if (next.done) return next.value
  }
}

async function driveAsync<T>(steps: Generator<number, T>): Promise<T> {
  while (true) {
    const next = steps.next()
    if (next.done) return next.value
    await sleep(next.value)
  }
}

function restoreWith(conn: Conn, sessionID: string, now: number): RestoreResult {
  const row = marker(conn.db, sessionID)
  if (!row || row.state === "hot") return { restored: false, rows: 0, durationMs: 0, state: row?.state }
  let file: string
  try {
    file = readableFileSync(conn.filename, row.file)
  } catch (error) {
    return restoreFailed(conn, sessionID, resolveColdFile(conn.filename, row.file), Date.now(), error)
  }
  const release = acquireCached(file)
  try {
    return drive(restoreSteps(conn, sessionID, now, file))
  } catch (error) {
    return restoreFailed(conn, sessionID, file, Date.now(), error)
  } finally {
    release()
  }
}

async function restoreWithAsync(conn: Conn, sessionID: string, now: number): Promise<RestoreResult> {
  const row = marker(conn.db, sessionID)
  if (!row || row.state === "hot") return { restored: false, rows: 0, durationMs: 0, state: row?.state }
  let file: string
  try {
    file = await readableFile(conn.filename, row.file)
  } catch (error) {
    return restoreFailed(conn, sessionID, resolveColdFile(conn.filename, row.file), Date.now(), error)
  }
  const release = acquireCached(file)
  try {
    return await driveAsync(restoreSteps(conn, sessionID, now, file))
  } catch (error) {
    return restoreFailed(conn, sessionID, file, Date.now(), error)
  } finally {
    release()
  }
}

// Restore on open, synchronous: the legacy core readers and the CLI. It runs
// once per cold session and then the marker reads "hot".
export function restoreSync(filename: string, sessionID: string, now = Date.now()): RestoreResult {
  if (filename === ":memory:") return { restored: false, rows: 0, durationMs: 0 }
  const conn = Conn.open(filename, 5000)
  try {
    if (!hasColdTable(conn.db)) return { restored: false, rows: 0, durationMs: 0 }
    return restoreWith(conn, sessionID, now)
  } finally {
    conn.close()
  }
}

// Restore on open, paced: each batch is followed by a gap so the JS thread keeps
// serving (2.65 s blocking for a 98 MB session before this). One restore per
// session at a time in this process; concurrent readers await the same one.
const inflight = new Map<string, Promise<RestoreResult>>()

export function restoreAsync(filename: string, sessionID: string, now = Date.now()): Promise<RestoreResult> {
  if (filename === ":memory:") return Promise.resolve({ restored: false, rows: 0, durationMs: 0 })
  const key = `${filename}\u0000${sessionID}`
  const running = inflight.get(key)
  if (running) return running
  const job = (async () => {
    const conn = Conn.open(filename, MOVER_BUSY_MS)
    try {
      if (!hasColdTable(conn.db)) return { restored: false, rows: 0, durationMs: 0 }
      return await busyRetryAsync(() => restoreWithAsync(conn, sessionID, now))
    } finally {
      conn.close()
    }
  })().finally(() => inflight.delete(key))
  inflight.set(key, job)
  return job
}

// `horde db restore all`: every session through the paced restore (bounded
// batches by rows and bytes, one commit per batch, a gap after each batch and
// after each session) on a connection that waits at most MOVER_BUSY_MS, so other
// writers interleave. The synchronous path ran the batches back to back under a
// 5 s busy timeout (writer max 2232 ms). Each batch is INSERT OR
// IGNORE and a marker turns hot only after its rows are verified, so a killed
// run resumes from the 'restoring' markers with no loss and no duplicates; the
// downgrade guard clears with the last hot marker.
export async function restoreAll(
  filename: string,
  ids: string[],
  onResult?: (sessionID: string, result: RestoreResult) => void,
  now = Date.now(),
): Promise<RestoreResult[]> {
  const results: RestoreResult[] = []
  for (const id of ids) {
    let result: RestoreResult
    try {
      result = await restoreAsync(filename, id, now)
    } catch (error) {
      result = { restored: false, rows: 0, durationMs: 0, error: String(error) }
    }
    results.push(result)
    onResult?.(id, result)
    await sleep(GAP_MIN_MS)
  }
  return results
}

async function busyRetryAsync<T>(body: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await body()
    } catch (error) {
      if (!isBusy(error) || attempt >= BUSY_ATTEMPTS) throw error
      await sleep(BUSY_PAUSE_MS)
    }
  }
}

// The cheap check readers run before hydrating parts: one primary-key lookup
// on the caller's own connection.
export const NEEDS_RESTORE_SQL = `SELECT state FROM archive_catalog WHERE session_id = ? AND state IN ('moving', 'cold', 'restoring')`

export function needsRestore(state: string | null | undefined) {
  return state === "moving" || state === "cold" || state === "restoring"
}

export type BackupRecord = { path: string; bytes: number; at: number; check: string }

// The newest verified backup: the automatic backup index first, then the
// record of a `horde db backup --to` copy.
export function readBackupRecord(filename: string): BackupRecord | undefined {
  const newest = ArchiveSeal.verifiedBackups(filename)[0]
  if (newest)
    return { path: path.join(ArchiveSeal.backupDir(filename), newest.file), bytes: newest.bytes, at: newest.at, check: newest.check }
  try {
    const record = JSON.parse(fs.readFileSync(backupRecordPath(filename), "utf8")) as BackupRecord
    if (record.check !== "ok") return undefined
    const stat = fs.statSync(record.path)
    if (stat.size !== record.bytes) return undefined
    return record
  } catch {
    return undefined
  }
}

// A verified backup to an explicit target (`horde db backup --to`), recorded as
// the backup cold storage requires before its first move. Runs in the archive worker.
export async function backupTo(filename: string, target: string, now = Date.now()): Promise<BackupRecord> {
  const zstTarget = target.endsWith(".zst") ? target.slice(0, -4) : target
  const stop = ArchiveSeal.syncWhileCopying(zstTarget)
  const { entry } = await ArchiveHost.run<{ entry: ArchiveSeal.BackupEntry }>("backup", { filename, target: zstTarget, now }).finally(stop)
  const record: BackupRecord = { path: path.join(path.dirname(zstTarget), entry.file), bytes: entry.bytes, at: now, check: entry.check }
  fs.mkdirSync(coldDir(filename), { recursive: true, mode: 0o700 })
  fs.writeFileSync(backupRecordPath(filename), JSON.stringify(record, null, 2), { mode: 0o600 })
  return record
}

// The automatic verified backup into <db>-backup/, rotated to `keep`.
export async function backupAuto(filename: string, input?: { now?: number; keep?: number }) {
  if (filename === ":memory:") throw new Error("in-memory database")
  ArchiveSeal.cleanTemp(ArchiveSeal.backupDir(filename))
  const now = input?.now ?? Date.now()
  const stop = ArchiveSeal.syncWhileCopying(ArchiveSeal.backupRawPath(filename, now))
  return await ArchiveHost.run<{ entry: ArchiveSeal.BackupEntry; removed: string[] }>("backup", {
    filename,
    now,
    keep: input?.keep,
  }).finally(stop)
}

export type CycleResult = {
  status: "ok" | "partial" | "skipped" | "error" | "dry-run"
  reason?: string
  trigger?: string
  sessionsMoved: number
  sessionsResumed: number
  sessionsRestored: number
  sessionsAborted: number
  rowsMoved: number
  historyRowsMoved: number
  bytesMoved: number
  batches: number
  maxBatchMs: number
  slowBatches?: { kind: "part" | "history"; rows: number; bytes: number; ms: number }[]
  durationMs: number
  eligibleSessions: number
  eligibleRows: number
  eligibleBytes: number
  files: string[]
  integrity: Record<string, string>
  integrityMs?: number
  errors: string[]
}

function eligibleSessions(db: SqlConn, cutoff: number, limit: number) {
  return db.all<{ id: string; time_updated: number }>(
    `SELECT s.id, s.time_updated FROM session s
     WHERE s.time_updated <= ?
       AND s.workspace_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM session_run_state r WHERE r.session_id = s.id AND r.status = 'running')
       AND NOT EXISTS (SELECT 1 FROM event_sequence es WHERE es.aggregate_id = s.id AND es.owner_id IS NOT NULL)
       AND NOT EXISTS (
         SELECT 1 FROM archive_catalog c WHERE c.session_id = s.id
           AND (c.state <> 'hot' OR COALESCE(c.restored_at, 0) > ?)
       )
       AND EXISTS (SELECT 1 FROM part p WHERE p.session_id = s.id)
     ORDER BY s.time_updated, s.id
     LIMIT ?`,
    cutoff,
    cutoff,
    limit,
  )
}

// Read-only count of what a cycle would move (dry run, `db cold --dry-run`, triggers).
// length() of TEXT needs the whole value; octet_length reads the record header.
export function estimate(filename: string, options: Pick<Options, "afterDays">, now = Date.now()) {
  const conn = Conn.open(filename, 5000)
  try {
    if (!hasColdTable(conn.db) || options.afterDays <= 0) return { sessions: 0, rows: 0, bytes: 0 }
    const cutoff = now - options.afterDays * DAY_MS
    const sessions = eligibleSessions(conn.db, cutoff, 1_000_000)
    let rows = 0
    let bytes = 0
    const size = octetLength(conn.db) ? "octet_length(data)" : "length(data)"
    for (const session of sessions) {
      const row = conn.db.get<{ n: number; b: number }>(
        `SELECT COUNT(*) AS n, COALESCE(SUM(${size}), 0) AS b FROM part WHERE session_id = ?`,
        session.id,
      )
      rows += row?.n ?? 0
      bytes += row?.b ?? 0
    }
    return { sessions: sessions.length, rows, bytes }
  } finally {
    conn.close()
  }
}

function octetLength(db: SqlConn) {
  try {
    db.get(`SELECT octet_length('a') AS n`)
    return true
  } catch {
    return false
  }
}

// Trigger probes are cached per database for six hours: the eligible-bytes sum
// reads every part row header of the idle sessions.
const ESTIMATE_TTL_MS = 6 * 60 * 60 * 1000
const estimateCache = new Map<string, { at: number; value: { sessions: number; rows: number; bytes: number }; historyRows: number }>()

export function resetEstimateCache() {
  estimateCache.clear()
}

function probe(conn: Conn, options: Options, now: number) {
  const cached = estimateCache.get(conn.filename)
  if (cached && now - cached.at < ESTIMATE_TTL_MS) return cached
  const value = estimate(conn.filename, options, now)
  const historyRows = hasHistory(conn.db) ? (conn.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM history_fts`)?.n ?? 0) : 0
  const entry = { at: now, value, historyRows }
  estimateCache.set(conn.filename, entry)
  return entry
}

export function freeDiskBytes(file: string) {
  try {
    const stat = statfsSync(fs.existsSync(file) ? path.dirname(file) : path.dirname(path.dirname(file)))
    return Number(stat.bavail) * Number(stat.bsize)
  } catch {
    return 0
  }
}

export function diskTotalBytes(file: string) {
  try {
    const stat = statfsSync(path.dirname(file))
    return Number(stat.blocks) * Number(stat.bsize)
  } catch {
    return 0
  }
}

function dirBytes(dir: string): number {
  let total = 0
  try {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) total += dirBytes(file)
      else if (entry.isFile()) total += fs.statSync(file).size
    }
  } catch {}
  return total
}

function fileBytes(file: string) {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

export function archivePathOf(filename: string) {
  const base = filename.endsWith(".db") ? filename.slice(0, -3) : filename
  return `${base}-archive.db`
}

export type Budget = { budget: number; used: number; cold: number; sealed: number; cache: number; archive: number; backups: number; ratio: number }

// D1: one budget for cold + sealed + event archive + backups: min(20 GB, 10% of disk) by default.
export function budget(filename: string, budgetBytes = 0): Budget {
  const total = diskTotalBytes(filename)
  const limit = budgetBytes > 0 ? budgetBytes : Math.min(20 * GB, Math.floor(total * 0.1)) || 20 * GB
  let cold = 0
  let sealed = 0
  try {
    for (const name of fs.readdirSync(coldDir(filename))) {
      const file = path.join(coldDir(filename), name)
      if (!parseSegment(name)) continue
      if (isSealed(name)) sealed += fileBytes(file)
      else cold += fileBytes(file)
    }
  } catch {}
  const cache = dirBytes(cacheDir(filename))
  const archive = fileBytes(archivePathOf(filename))
  const backups = dirBytes(ArchiveSeal.backupDir(filename))
  const used = cold + sealed + cache + archive + backups
  return { budget: limit, used, cold, sealed, cache, archive, backups, ratio: limit > 0 ? used / limit : 0 }
}

function acquire(db: SqlConn, owner: string, now: number) {
  return (
    db.run(
      `INSERT INTO db_upkeep (id, owner, expires_at, heartbeat_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at, heartbeat_at = excluded.heartbeat_at
       WHERE db_upkeep.expires_at <= ?`,
      LEASE_ID,
      owner,
      now + LEASE_TTL_MS,
      now,
      now,
    ) > 0
  )
}

function heartbeat(db: SqlConn, owner: string, now: number) {
  return (
    db.run(
      `UPDATE db_upkeep SET expires_at = ?, heartbeat_at = ? WHERE id = ? AND owner = ?`,
      now + LEASE_TTL_MS,
      now,
      LEASE_ID,
      owner,
    ) > 0
  )
}

function release(db: SqlConn, owner: string, result: CycleResult, now: number) {
  db.run(
    `UPDATE db_upkeep SET expires_at = 0, last_run_at = ?, last_status = ?, last_duration_ms = ?,
       last_rows_removed = ?, last_estimated_rows = ?, last_rows_remaining = ?, last_error = ?
     WHERE id = ? AND owner = ?`,
    now,
    result.status === "dry-run" || result.status === "skipped" ? "ok" : result.status,
    result.durationMs,
    result.rowsMoved,
    result.sessionsMoved,
    result.eligibleSessions,
    result.errors.length ? result.errors.join("; ").slice(0, 500) : null,
    LEASE_ID,
    owner,
  )
}

// One db_upkeep_log row per pass that did or attempted work (log, not policy).
export function logPass(
  filename: string,
  entry: { kind: string; status: string; rows?: number; bytes?: number; durationMs?: number; maxBatchMs?: number; detail?: unknown },
  now = Date.now(),
) {
  if (filename === ":memory:" || !fs.existsSync(filename)) return
  const conn = Conn.open(filename, MOVER_BUSY_MS)
  try {
    if (!hasTable(conn.db, "db_upkeep_log")) return
    conn.immediate(() =>
      conn.db.run(
        `INSERT INTO db_upkeep_log (at, kind, status, rows, bytes, duration_ms, max_batch_ms, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        now,
        entry.kind,
        entry.status,
        Math.floor(entry.rows ?? 0),
        Math.floor(entry.bytes ?? 0),
        Math.floor(entry.durationMs ?? 0),
        Math.floor(entry.maxBatchMs ?? 0),
        entry.detail === undefined ? null : JSON.stringify(entry.detail).slice(0, 4000),
      ),
    )
  } catch {
  } finally {
    conn.close()
  }
}

// Topic headings by SQL only: title, first user prompt, top tools, top files.
function catalogMeta(db: SqlConn, sessionID: string) {
  const session =
    db.get<{ title: string | null; project_id: string | null; directory: string | null; parent_id: string | null }>(
      `SELECT * FROM session WHERE id = ?`,
      sessionID,
    ) ?? { title: null, project_id: null, directory: null, parent_id: null }
  const range = db.get<{ a: number | null; b: number | null }>(
    `SELECT MIN(time_created) AS a, MAX(time_updated) AS b FROM cold.part WHERE session_id = ?`,
    sessionID,
  )
  const topics: string[] = []
  try {
    const first = db.get<{ text: string | null }>(
      `SELECT json_extract(data, '$.text') AS text FROM cold.part
       WHERE session_id = ? AND json_extract(data, '$.type') = 'text' AND json_extract(data, '$.synthetic') IS NOT 1
         AND message_id IN (SELECT id FROM main.message WHERE session_id = ? AND json_extract(data, '$.role') = 'user')
       ORDER BY id LIMIT 1`,
      sessionID,
      sessionID,
    )?.text
    if (first) topics.push(first.replace(/\s+/g, " ").trim().slice(0, 200))
    const tools = db
      .all<{ tool: string }>(
        `SELECT json_extract(data, '$.tool') AS tool FROM cold.part
         WHERE session_id = ? AND json_extract(data, '$.type') = 'tool'
         GROUP BY tool ORDER BY COUNT(*) DESC LIMIT 8`,
        sessionID,
      )
      .map((row) => row.tool)
      .filter(Boolean)
    if (tools.length) topics.push(`tools: ${tools.join(" ")}`)
    const files = db
      .all<{ file: string }>(
        `SELECT COALESCE(json_extract(data, '$.state.input.filePath'), json_extract(data, '$.state.input.path')) AS file FROM cold.part
         WHERE session_id = ? AND json_extract(data, '$.type') = 'tool' AND file IS NOT NULL
         GROUP BY file ORDER BY COUNT(*) DESC LIMIT 10`,
        sessionID,
      )
      .map((row) => row.file)
      .filter((file) => typeof file === "string")
    if (files.length) topics.push(`files: ${files.join(" ")}`)
  } catch {}
  return {
    title: session.title ?? "",
    project_id: session.project_id ?? null,
    directory: session.directory ?? null,
    parent_id: session.parent_id ?? null,
    topics: topics.join("\n"),
    time_from: range?.a ?? null,
    time_to: range?.b ?? null,
  }
}

type MoveOutcome = "moved" | "stopped" | "aborted" | "error"

class Mover {
  result: CycleResult
  pacer: Pacer
  historyPacer: Pacer
  constructor(
    readonly conn: Conn,
    readonly owner: string,
    readonly options: Options,
    readonly deadline: number,
    readonly now: number,
    readonly started: number,
  ) {
    this.pacer = new Pacer(options.batchRows, options.batchBytes, Math.max(GAP_MIN_MS, options.pauseMs))
    this.historyPacer = new Pacer(
      Math.min(options.batchRows, HISTORY_BATCH_ROWS),
      Math.min(options.batchBytes, HISTORY_BATCH_BYTES),
      Math.max(GAP_MIN_MS, options.pauseMs),
    )
    this.result = emptyResult("ok", undefined, started)
  }

  get db() {
    return this.conn.db
  }

  get history() {
    return this.options.moveHistory && hasHistory(this.db)
  }

  expired() {
    return Date.now() >= this.deadline
  }

  touch(file: string) {
    if (!this.result.files.includes(file)) this.result.files.push(file)
  }

  // The gate every write re-checks inside its transaction: the session did not
  // change since the copy, no turn runs and no remote owner took it.
  sessionUnchanged(sessionID: string, timeUpdated: number) {
    return (
      this.db.get(
        `SELECT 1 AS ok FROM session s WHERE s.id = ? AND s.time_updated = ? AND s.workspace_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM session_run_state r WHERE r.session_id = s.id AND r.status = 'running')
           AND NOT EXISTS (SELECT 1 FROM event_sequence es WHERE es.aggregate_id = s.id AND es.owner_id IS NOT NULL)`,
        sessionID,
        timeUpdated,
      ) !== undefined
    )
  }

  async copy(sessionID: string, file: string) {
    if (!(await busyRetry(() => heartbeat(this.db, this.owner, Date.now())))) throw new Error("cold storage lease lost")
    this.conn.attach(file)
    this.touch(file)
    let after = ""
    while (true) {
      const next = nextBatch(this.db, "main.part", sessionID, after, this.options)
      if (!next) break
      const batchStart = Date.now()
      this.conn.coldTx(() =>
        this.db.run(
          `INSERT INTO cold.part (${COLS}, moved_at) SELECT ${COLS}, ? FROM main.part
           WHERE session_id = ? AND id > ? AND id <= ?
           ON CONFLICT(id) DO UPDATE SET message_id = excluded.message_id, session_id = excluded.session_id,
             time_created = excluded.time_created, time_updated = excluded.time_updated, data = excluded.data,
             moved_at = excluded.moved_at
           WHERE NOT (${SAME("part", "excluded")})`,
          this.now,
          sessionID,
          after,
          next.last,
        ),
      )
      this.result.maxBatchMs = Math.max(this.result.maxBatchMs, Date.now() - batchStart)
      after = next.last
      await sleep(0)
    }
    if (this.history) {
      after = ""
      while (true) {
        const next = nextHistoryBatch(this.db, "main.history_fts", sessionID, after, this.options)
        if (!next) break
        this.conn.coldTx(() =>
          this.db.run(
            `INSERT INTO cold.history (${HCOLS}) SELECT ${HCOLS} FROM main.history_fts
             WHERE session_id = ? AND part_id > ? AND part_id <= ?
             ON CONFLICT(part_id) DO UPDATE SET session_id = excluded.session_id, message_id = excluded.message_id,
               project_id = excluded.project_id, kind = excluded.kind, tool_name = excluded.tool_name, body = excluded.body,
               time_created = excluded.time_created, body_idx = excluded.body_idx
             WHERE NOT (${HSAME("history", "excluded")})`,
            sessionID,
            after,
            next.last,
          ),
        )
        after = next.last
        await sleep(0)
      }
    }
    // Cold rows of this session that the live table no longer has (deleted by a
    // revert or compaction after an earlier restore) are kept apart, never deleted,
    // so a later restore cannot bring them back.
    this.conn.coldTx(() => {
      // Only while the session is hot in the live file: if another runner already
      // moved it (lease lost during a suspend), its live rows are gone on purpose
      // and the cold copy is the only copy.
      const row = marker(this.db, sessionID)
      if (row && row.state !== "hot") throw new Error(`${sessionID}: marker ${row.state} during copy`)
      this.db.run(
        `INSERT INTO cold.part_superseded (${COLS}, superseded_at) SELECT ${COLS}, ? FROM cold.part c
         WHERE c.session_id = ? AND NOT EXISTS (SELECT 1 FROM main.part p WHERE p.id = c.id)`,
        this.now,
        sessionID,
      )
      this.db.run(
        `DELETE FROM cold.part WHERE session_id = ? AND id IN (
           SELECT c.id FROM cold.part c WHERE c.session_id = ? AND NOT EXISTS (SELECT 1 FROM main.part p WHERE p.id = c.id))`,
        sessionID,
        sessionID,
      )
      // History rows are a derived index: one the live index no longer has is stale.
      if (this.history)
        this.db.run(
          `DELETE FROM cold.history WHERE session_id = ? AND part_id IN (
             SELECT c.part_id FROM cold.history c WHERE c.session_id = ? AND NOT EXISTS (SELECT 1 FROM main.history_fts h WHERE h.part_id = c.part_id))`,
          sessionID,
          sessionID,
        )
    })
  }

  verify(sessionID: string) {
    const hot = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM main.part WHERE session_id = ?`, sessionID)?.n ?? 0
    const same =
      this.db.get<{ n: number }>(
        `SELECT COUNT(*) AS n FROM main.part p JOIN cold.part c ON c.id = p.id WHERE p.session_id = ? AND ${SAME("p", "c")}`,
        sessionID,
      )?.n ?? 0
    const cold = coldHash(this.db, sessionID)
    let historyOk = true
    let historyRows = 0
    if (this.history) {
      const hotH = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM main.history_fts WHERE session_id = ?`, sessionID)?.n ?? 0
      const sameH =
        this.db.get<{ n: number }>(
          `SELECT COUNT(*) AS n FROM main.history_fts h JOIN cold.history c ON c.part_id = h.part_id WHERE h.session_id = ? AND ${HSAME("h", "c")}`,
          sessionID,
        )?.n ?? 0
      historyRows = coldHistoryCount(this.db, sessionID)
      historyOk = hotH === sameH && historyRows === hotH
    }
    return { ok: hot === same && cold.rows === hot && historyOk, hot, same, historyRows, ...cold }
  }

  // One paced delete loop over the live table; the lease heartbeat rides in the
  // same transaction so the writer lock is taken once per batch.
  async deleteRows(
    sessionID: string,
    timeUpdated: number,
    kind: "part" | "history",
  ): Promise<"done" | "stopped" | "changed"> {
    let after = ""
    const pacer = kind === "part" ? this.pacer : this.historyPacer
    while (true) {
      if (this.expired()) return "stopped"
      const next =
        kind === "part"
          ? nextBatch(this.db, "main.part", sessionID, after, pacer.options())
          : nextHistoryBatch(this.db, "main.history_fts", sessionID, after, pacer.options())
      if (!next) return "done"
      const batchStart = Date.now()
      const removed = await busyRetry(() =>
        this.conn.immediate(() => {
          const row = marker(this.db, sessionID)
          if (row?.state !== "moving" || !this.sessionUnchanged(sessionID, timeUpdated)) return -1
          if (!heartbeat(this.db, this.owner, Date.now())) return -2
          if (kind === "part")
            return this.db.run(
              `DELETE FROM main.part WHERE rowid IN (
                 SELECT p.rowid FROM main.part p JOIN cold.part c ON c.id = p.id
                 WHERE p.session_id = ? AND p.id > ? AND p.id <= ? AND ${SAME("p", "c")})`,
              sessionID,
              after,
              next.last,
            )
          return this.db.run(
            `DELETE FROM main.history_fts WHERE rowid IN (
               SELECT h.rowid FROM main.history_fts h JOIN cold.history c ON c.part_id = h.part_id
               WHERE h.session_id = ? AND h.part_id > ? AND h.part_id <= ? AND ${HSAME("h", "c")})`,
            sessionID,
            after,
            next.last,
          )
        }),
      )
      const ms = Date.now() - batchStart
      pacer.record(ms)
      this.result.maxBatchMs = Math.max(this.result.maxBatchMs, ms)
      if (ms > SLOW_BATCH_MS && (this.result.slowBatches ??= []).length < 20)
        this.result.slowBatches.push({ kind, rows: next.count, bytes: next.bytes, ms })
      if (removed === -2) throw new Error("cold storage lease lost")
      if (removed < 0) return "changed"
      if (kind === "part") {
        this.result.rowsMoved += removed
        this.result.bytesMoved += next.bytes
      } else this.result.historyRowsMoved += removed
      this.result.batches++
      after = next.last
      try {
        this.db.get(`PRAGMA main.wal_checkpoint(PASSIVE)`)
      } catch {}
      await sleep(pacer.gap())
    }
  }

  async finish(sessionID: string, timeUpdated: number): Promise<MoveOutcome> {
    // History rows first: a part of a moving session never loses its index row
    // while the part is still hot.
    let outcome: "done" | "stopped" | "changed" = "done"
    if (this.history) outcome = await this.deleteRows(sessionID, timeUpdated, "history")
    if (outcome === "done") outcome = await this.deleteRows(sessionID, timeUpdated, "part")
    if (outcome === "stopped") return "stopped"
    const left = this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM main.part WHERE session_id = ?`, sessionID)?.n ?? 0
    const leftH = this.history
      ? (this.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM main.history_fts WHERE session_id = ?`, sessionID)?.n ?? 0)
      : 0
    if (outcome === "done" && left === 0 && leftH === 0) {
      const marked = await busyRetry(() =>
        this.conn.immediate(() =>
          this.db.run(
            `UPDATE archive_catalog SET state = 'cold', moved_at = ? WHERE session_id = ? AND state = 'moving'`,
            Date.now(),
            sessionID,
          ),
        ),
      )
      if (marked > 0) return "moved"
    }
    // The session changed, a reader started a restore, or rows differ from their
    // cold copy: bring everything back and leave the session hot.
    const restore = await restoreWithAsync(this.conn, sessionID, this.now)
    if (restore.error) this.result.errors.push(`${sessionID}: ${restore.error}`)
    return "aborted"
  }

  async move(session: { id: string; time_updated: number }): Promise<MoveOutcome> {
    const existing = marker(this.db, session.id)
    if (existing && existing.state !== "hot") return "aborted"
    // A restored session goes back to its raw file; a sealed one to the next segment.
    const file =
      existing?.file && !isSealed(existing.file)
        ? resolveColdFile(this.conn.filename, existing.file)
        : monthFile(this.conn.filename, session.time_updated)
    await this.copy(session.id, file)
    const check = this.verify(session.id)
    if (!check.ok) {
      this.result.errors.push(`${session.id}: verify failed hot ${check.hot} same ${check.same} cold ${check.rows}`)
      return "error"
    }
    const meta = catalogMeta(this.db, session.id)
    const history = this.history
    const marked = await busyRetry(() =>
      this.conn.immediate(() => {
        if (!this.sessionUnchanged(session.id, session.time_updated)) return false
        const row = marker(this.db, session.id)
        if (row && row.state !== "hot") return false
        this.db.run(
          `INSERT INTO archive_catalog (id, kind, session_id, file, sealed, state, part_rows, part_bytes, history_rows, hash,
             session_time_updated, project_id, directory, parent_id, title, topics, time_from, time_to, moved_at, restored_at)
           VALUES (?, 'cold-session', ?, ?, 0, 'moving', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
           ON CONFLICT(session_id) DO UPDATE SET file = excluded.file, sealed = 0, state = 'moving', part_rows = excluded.part_rows,
             part_bytes = excluded.part_bytes, history_rows = excluded.history_rows, hash = excluded.hash,
             session_time_updated = excluded.session_time_updated, project_id = excluded.project_id,
             directory = excluded.directory, parent_id = excluded.parent_id, title = excluded.title, topics = excluded.topics,
             time_from = excluded.time_from, time_to = excluded.time_to, moved_at = NULL`,
          session.id,
          session.id,
          path.basename(file),
          check.rows,
          check.bytes,
          check.historyRows,
          check.hash,
          session.time_updated,
          meta.project_id,
          meta.directory,
          meta.parent_id,
          meta.title,
          meta.topics,
          meta.time_from,
          meta.time_to,
          existing?.restored_at ?? null,
        )
        // Part id -> session for readers that only hold a part id (History.get).
        if (history && hasTable(this.db, "archive_part"))
          this.db.run(
            `INSERT OR IGNORE INTO archive_part (part_id, session_id)
             SELECT CASE WHEN instr(part_id, '#') > 0 THEN substr(part_id, 1, instr(part_id, '#') - 1) ELSE part_id END, session_id
             FROM cold.history WHERE session_id = ?`,
            session.id,
          )
        setGuard(this.db)
        return true
      }),
    )
    if (!marked) return "aborted"
    return await this.finish(session.id, session.time_updated)
  }

  async resume() {
    const rows = this.db.all<Marker>(`SELECT * FROM archive_catalog WHERE kind = 'cold-session' AND state IN ('moving', 'restoring')`)
    for (const row of rows) {
      if (this.expired()) return
      if (row.state === "restoring") {
        const restore = await restoreWithAsync(this.conn, row.session_id, this.now)
        if (restore.restored) this.result.sessionsRestored++
        else if (restore.error) this.result.errors.push(`${row.session_id}: ${restore.error}`)
        continue
      }
      const file = resolveColdFile(this.conn.filename, row.file)
      this.conn.attach(file)
      this.touch(file)
      const outcome = await this.finish(row.session_id, row.session_time_updated)
      if (outcome === "moved") this.result.sessionsResumed++
      if (outcome === "aborted") this.result.sessionsAborted++
    }
  }

  // integrity_check reads the whole cold file on the JS thread (0.8 s for 1.1 GB
  // measured), so the idle pass checks each file at most once per
  // integrityEveryMs; `horde db cold` passes 0 and checks every touched file.
  integrity() {
    const started = Date.now()
    this.conn.detach()
    for (const file of this.result.files) {
      if (this.options.integrityEveryMs > 0) {
        const last = Number(lastIntegrity.get(file) ?? 0)
        if (Date.now() - last < this.options.integrityEveryMs) {
          this.result.integrity[file] = "skipped (checked recently)"
          continue
        }
      }
      try {
        const check = openSqlConn(file, { readonly: true })
        try {
          this.result.integrity[file] = check
            .all<{ integrity_check: string }>("PRAGMA integrity_check")
            .map((row) => row.integrity_check)
            .join("; ")
        } finally {
          check.close()
        }
      } catch (error) {
        this.result.integrity[file] = `error: ${String(error)}`
      }
      if (this.result.integrity[file] === "ok") lastIntegrity.set(file, Date.now())
      else this.result.errors.push(`integrity ${file}: ${this.result.integrity[file]}`)
    }
    this.result.integrityMs = Date.now() - started
  }
}

function emptyResult(status: CycleResult["status"], reason: string | undefined, started: number): CycleResult {
  return {
    status,
    ...(reason ? { reason } : {}),
    sessionsMoved: 0,
    sessionsResumed: 0,
    sessionsRestored: 0,
    sessionsAborted: 0,
    rowsMoved: 0,
    historyRowsMoved: 0,
    bytesMoved: 0,
    batches: 0,
    maxBatchMs: 0,
    durationMs: Date.now() - started,
    eligibleSessions: 0,
    eligibleRows: 0,
    eligibleBytes: 0,
    files: [],
    integrity: {},
    errors: [],
  }
}

// Which trigger asks for a move now, if any.
export function trigger(
  input: { hotBytes: number; eligibleBytes: number; historyRows: number; historyP95?: number },
  options: Pick<Options, "hotSoftBytes" | "minEligibleBytes" | "minEligibleRatio" | "historyRowsTrigger" | "historyP95Ms">,
) {
  if (input.eligibleBytes <= 0) return undefined
  if (options.hotSoftBytes > 0 && input.hotBytes >= options.hotSoftBytes) return `hot file ${input.hotBytes} B >= soft ${options.hotSoftBytes} B`
  if (options.minEligibleBytes > 0 && input.eligibleBytes >= options.minEligibleBytes)
    return `eligible ${input.eligibleBytes} B >= ${options.minEligibleBytes} B`
  if (options.minEligibleRatio > 0 && input.hotBytes > 0 && input.eligibleBytes >= input.hotBytes * options.minEligibleRatio)
    return `eligible ${input.eligibleBytes} B >= ${Math.round(options.minEligibleRatio * 100)}% of hot`
  if (options.historyRowsTrigger > 0 && input.historyRows > options.historyRowsTrigger)
    return `history rows ${input.historyRows} > ${options.historyRowsTrigger}`
  if (options.historyP95Ms > 0 && (input.historyP95 ?? 0) > options.historyP95Ms)
    return `history search p95 ${input.historyP95} ms > ${options.historyP95Ms} ms`
  return undefined
}

// One bounded cold-storage pass. Single runner per data home through the
// db_upkeep lease row 2.
export async function runCycle(input: {
  filename: string
  options?: Partial<Options>
  now?: number
  owner?: string
}): Promise<CycleResult> {
  const options = { ...DEFAULTS, ...input.options }
  const started = Date.now()
  const now = input.now ?? started
  const owner = input.owner ?? `cold-${process.pid}-${Math.random().toString(36).slice(2)}`
  const empty = (status: CycleResult["status"], reason: string) => emptyResult(status, reason, started)
  if (input.filename === ":memory:") return empty("skipped", "in-memory database")
  if (options.afterDays <= 0) return empty("skipped", "disabled")
  if (options.minFreeBytes > 0 && freeDiskBytes(input.filename) < options.minFreeBytes)
    return empty("skipped", `free disk below ${options.minFreeBytes} B; upkeep writes paused`)
  const conn = Conn.open(input.filename, MOVER_BUSY_MS)
  try {
    if (!hasColdTable(conn.db)) return empty("skipped", "archive_catalog table missing")
    const cutoff = now - options.afterDays * DAY_MS
    const pending = conn.db.get(`SELECT 1 AS ok FROM archive_catalog WHERE kind = 'cold-session' AND state IN ('moving', 'restoring') LIMIT 1`)
    const first = eligibleSessions(conn.db, cutoff, 1)
    if (!pending && first.length === 0) return empty("skipped", "no work")
    let why: string | undefined = options.force ? "forced" : undefined
    if (!why && first.length > 0) {
      const probed = probe(conn, options, now)
      why = trigger(
        {
          hotBytes: fileBytes(input.filename),
          eligibleBytes: probed.value.bytes,
          historyRows: probed.historyRows,
          historyP95: options.historyP95,
        },
        options,
      )
      if (!why && !pending) {
        const result = empty("skipped", "below thresholds")
        result.eligibleSessions = probed.value.sessions
        result.eligibleRows = probed.value.rows
        result.eligibleBytes = probed.value.bytes
        return result
      }
    }
    if (options.dryRun) {
      conn.close()
      const counted = estimate(input.filename, options, now)
      return {
        ...empty("dry-run", "dry run: nothing written"),
        ...(why ? { trigger: why } : {}),
        eligibleSessions: counted.sessions,
        eligibleRows: counted.rows,
        eligibleBytes: counted.bytes,
      }
    }
    const spent = budget(input.filename, options.budgetBytes)
    if (!pending && spent.used >= spent.budget)
      return empty("skipped", `archive budget reached (${spent.used} of ${spent.budget} B); moves paused`)
    if (options.requireBackup) {
      const moved = conn.db.get(`SELECT 1 AS ok FROM archive_catalog WHERE kind = 'cold-session' LIMIT 1`)
      if (!moved && !readBackupRecord(input.filename))
        return empty("skipped", "no verified backup; a backup runs before the first move")
    }
    if (!(await busyRetry(() => acquire(conn.db, owner, Date.now())))) return empty("skipped", "lease held by another process")
    const mover = new Mover(conn, owner, options, started + options.budgetMs, now, started)
    if (why) mover.result.trigger = why
    try {
      await mover.resume()
      while (!mover.expired() && why) {
        const page = eligibleSessions(conn.db, cutoff, 20)
        if (page.length === 0) break
        let progressed = false
        for (const session of page) {
          if (mover.expired()) break
          if (options.minFreeBytes > 0 && freeDiskBytes(input.filename) < options.minFreeBytes) {
            mover.result.reason = "free disk below the guard; moves paused"
            break
          }
          const outcome = await mover.move(session)
          if (outcome === "moved") {
            mover.result.sessionsMoved++
            progressed = true
          } else if (outcome === "aborted") mover.result.sessionsAborted++
          else if (outcome === "error") {
            mover.result.status = "error"
            break
          }
          await sleep(mover.pacer.gap())
        }
        if (!progressed || mover.result.status === "error" || mover.result.reason) break
      }
      mover.result.eligibleSessions = eligibleSessions(conn.db, cutoff, 1_000_000).length
      if (mover.result.status === "ok" && mover.result.eligibleSessions > 0 && why) mover.result.status = "partial"
      if (mover.result.rowsMoved > 0 || mover.result.sessionsResumed > 0) mover.integrity()
      if (mover.result.errors.length && mover.result.status !== "error") mover.result.status = "error"
    } catch (error) {
      mover.result.status = "error"
      mover.result.errors.push(String(error))
    }
    mover.result.durationMs = Date.now() - started
    try {
      await busyRetry(() => release(conn.db, owner, mover.result, Date.now()))
    } catch {}
    if (mover.result.sessionsMoved + mover.result.sessionsResumed + mover.result.sessionsRestored > 0) {
      resetEstimateCache()
      writeCatalogMirror(input.filename)
    }
    return mover.result
  } catch (error) {
    const result = empty("error", String(error))
    result.errors.push(String(error))
    return result
  } finally {
    conn.close()
  }
}

// catalog.json: a rebuildable mirror of the catalogue next to the cold files, so
// a lost live database still leaves a readable index of the archive.
export function writeCatalogMirror(filename: string) {
  if (filename === ":memory:") return
  try {
    const db = openSqlConn(filename, { readonly: true })
    let rows: Marker[] = []
    try {
      if (!hasColdTable(db)) return
      rows = db.all<Marker>(`SELECT * FROM archive_catalog ORDER BY time_to, id`)
    } finally {
      db.close()
    }
    fs.mkdirSync(coldDir(filename), { recursive: true, mode: 0o700 })
    const target = catalogMirrorPath(filename)
    fs.writeFileSync(`${target}.tmp`, JSON.stringify({ version: 1, at: Date.now(), entries: rows }, null, 1), { mode: 0o600 })
    fs.renameSync(`${target}.tmp`, target)
  } catch {}
}

export type SealResult = {
  status: "ok" | "skipped" | "error"
  reason?: string
  sealed: { file: string; rawBytes: number; zstBytes: number; durationMs: number }[]
  errors: string[]
  durationMs: number
}

// Closed months whose sessions can no longer go cold into them: month end +
// afterDays + sealAfterDays, no session moving or restoring in the file.
export function sealCandidates(filename: string, afterDays: number, sealAfterDays: number, now = Date.now()) {
  const dir = coldDir(filename)
  const out: { file: string; rawBytes: number; newestMove: number }[] = []
  let names: string[] = []
  try {
    names = fs.readdirSync(dir).sort()
  } catch {
    return out
  }
  const db = fs.existsSync(filename) ? openSqlConn(filename, { readonly: true }) : undefined
  try {
    for (const name of names) {
      const seg = parseSegment(name)
      if (!seg || seg.sealed) continue
      const monthEnd = Date.UTC(seg.year, seg.month, 1)
      if (now < monthEnd + (afterDays + sealAfterDays) * DAY_MS) continue
      const busy = db?.get(
        `SELECT 1 AS ok FROM archive_catalog WHERE file = ? AND state IN ('moving', 'restoring') LIMIT 1`,
        name,
      )
      if (busy) continue
      const newestMove =
        db?.get<{ t: number | null }>(`SELECT MAX(moved_at) AS t FROM archive_catalog WHERE file = ?`, name)?.t ?? 0
      out.push({ file: path.join(dir, name), rawBytes: fileBytes(path.join(dir, name)), newestMove })
    }
  } finally {
    db?.close()
  }
  return out
}

// Seal each candidate in the archive worker, then point the catalogue at the
// .zst in one write transaction and only then remove the raw file.
export async function sealPass(
  filename: string,
  input: { afterDays: number; sealAfterDays: number; minFreeBytes?: number; now?: number; owner?: string },
): Promise<SealResult> {
  const started = Date.now()
  const now = input.now ?? started
  const result: SealResult = { status: "ok", sealed: [], errors: [], durationMs: 0 }
  if (filename === ":memory:") return { ...result, status: "skipped", reason: "in-memory database" }
  ArchiveSeal.cleanTemp(coldDir(filename))
  const candidates = sealCandidates(filename, input.afterDays, input.sealAfterDays, now)
  if (candidates.length === 0) return { ...result, status: "skipped", reason: "no closed month", durationMs: Date.now() - started }
  const conn = Conn.open(filename, MOVER_BUSY_MS)
  const owner = input.owner ?? `seal-${process.pid}-${Math.random().toString(36).slice(2)}`
  try {
    if (!(await busyRetry(() => acquire(conn.db, owner, Date.now()))))
      return { ...result, status: "skipped", reason: "lease held by another process", durationMs: Date.now() - started }
    try {
      for (const candidate of candidates) {
        const zst = `${candidate.file}.zst`
        const need = candidate.rawBytes * 1.3 + (input.minFreeBytes ?? GB)
        if (freeDiskBytes(filename) < need) {
          result.reason = `free disk below ${Math.round(need)} B for ${path.basename(candidate.file)}`
          break
        }
        const sealStart = Date.now()
        try {
          let ok = false
          if (fs.existsSync(zst)) ok = await ArchiveHost.run<boolean>("verify-sealed", { zst })
          if (!ok) {
            fs.rmSync(zst, { force: true })
            fs.rmSync(ArchiveSeal.sealRecordPath(zst), { force: true })
            await ArchiveHost.run<ArchiveSeal.SealRecord>("seal", { raw: candidate.file, now })
          }
          const record = ArchiveSeal.readSealRecord(zst)
          if (!record) throw new Error(`seal record missing for ${zst}`)
          await busyRetry(() =>
            conn.immediate(() => {
              if (!heartbeat(conn.db, owner, Date.now())) throw new Error("seal lease lost")
              const moving = conn.db.get(
                `SELECT 1 AS ok FROM archive_catalog WHERE file = ? AND state IN ('moving', 'restoring') LIMIT 1`,
                path.basename(candidate.file),
              )
              if (moving) throw new Error(`session in motion in ${path.basename(candidate.file)}`)
              conn.db.run(`UPDATE archive_catalog SET file = ?, sealed = 1 WHERE file = ?`, path.basename(zst), path.basename(candidate.file))
            }),
          )
          for (const suffix of ["", "-wal", "-shm"]) fs.rmSync(`${candidate.file}${suffix}`, { force: true })
          result.sealed.push({
            file: path.basename(zst),
            rawBytes: candidate.rawBytes,
            zstBytes: record.zstBytes,
            durationMs: Date.now() - sealStart,
          })
        } catch (error) {
          result.status = "error"
          result.errors.push(`${path.basename(candidate.file)}: ${String(error)}`)
        }
      }
    } finally {
      try {
        await busyRetry(() => conn.db.run(`UPDATE db_upkeep SET expires_at = 0 WHERE id = ? AND owner = ?`, LEASE_ID, owner))
      } catch {}
    }
  } finally {
    conn.close()
  }
  if (result.sealed.length) writeCatalogMirror(filename)
  result.durationMs = Date.now() - started
  return result
}

// Decompressed copies of sealed months are derived data, rebuilt from the sealed file
// on the next read. Eviction per upkeep tick: stale .tmp files, copies unused for
// CACHE_IDLE_MS, then least recently used until the cache fits its cap
// (min(1 GB, 2% of the archive budget)). Copies in use in this process or used within
// CACHE_RECENT_MS are never removed. Last use = mtime, refreshed on every cache hit.
export const CACHE_IDLE_MS = 7 * DAY_MS
export const CACHE_RECENT_MS = 10 * 60 * 1000
const CACHE_TMP_MS = 60 * 60 * 1000

export type CacheEviction = { removed: string[]; bytesFreed: number; bytesKept: number; cap: number }

export function cacheCap(filename: string, budgetBytes = 0) {
  return Math.min(GB, Math.floor(budget(filename, budgetBytes).budget * 0.02))
}

export function evictCache(filename: string, input?: { cap?: number; now?: number }): CacheEviction {
  const now = input?.now ?? Date.now()
  const cap = input?.cap ?? cacheCap(filename)
  const out: CacheEviction = { removed: [], bytesFreed: 0, bytesKept: 0, cap }
  const dir = cacheDir(filename)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return out
  }
  const entries: { file: string; bytes: number; used: number }[] = []
  for (const name of names) {
    const file = path.join(dir, name)
    let stat: fs.Stats
    try {
      stat = fs.statSync(file)
    } catch {
      continue
    }
    if (!stat.isFile()) continue
    entries.push({ file, bytes: stat.size, used: stat.mtimeMs })
  }
  const remove = (entry: { file: string; bytes: number }) => {
    try {
      fs.rmSync(entry.file, { force: true })
      out.removed.push(path.basename(entry.file))
      out.bytesFreed += entry.bytes
      return true
    } catch {
      return false
    }
  }
  const keep: typeof entries = []
  for (const entry of entries) {
    const busy = cacheInUse.has(entry.file) || now - entry.used < CACHE_RECENT_MS
    if (entry.file.endsWith(".tmp")) {
      if (!busy && now - entry.used > CACHE_TMP_MS) remove(entry)
      else keep.push(entry)
      continue
    }
    if (!busy && now - entry.used > CACHE_IDLE_MS && remove(entry)) continue
    keep.push(entry)
  }
  let total = keep.reduce((sum, entry) => sum + entry.bytes, 0)
  for (const entry of [...keep].sort((a, b) => a.used - b.used)) {
    if (total <= cap) break
    if (cacheInUse.has(entry.file) || now - entry.used < CACHE_RECENT_MS) continue
    if (remove(entry)) total -= entry.bytes
  }
  out.bytesKept = total
  return out
}

type CatalogRow = Omit<CatalogHit, "sealed"> & { sealed: number }

export type CatalogHit = {
  id: string
  session_id: string
  title: string
  topics: string
  directory: string | null
  project_id: string | null
  file: string
  sealed: boolean
  state: string
  part_rows: number
  time_from: number | null
  time_to: number | null
}

// Catalogue search (always hot, small): archived sessions whose title, topics or
// directory match. ftsQuery uses the same syntax as history search.
export function searchCatalog(filename: string, ftsQuery: string, input?: { projectID?: string; directory?: string; limit?: number }): CatalogHit[] {
  if (filename === ":memory:" || !ftsQuery || !fs.existsSync(filename)) return []
  const db = openSqlConn(filename, { readonly: true })
  try {
    if (!hasTable(db, "archive_catalog_fts")) return []
    const params: (string | number)[] = [ftsQuery]
    let where = ""
    if (input?.projectID) {
      where = "AND c.project_id = ?"
      params.push(input.projectID)
    }
    if (input?.directory !== undefined) {
      where += " AND rtrim(c.directory, '/') = rtrim(?, '/')"
      params.push(input.directory)
    }
    params.push(Math.min(input?.limit ?? 5, 50))
    return db
      .all<CatalogRow>(
        `SELECT c.id, c.session_id, c.title, c.topics, c.directory, c.project_id, c.file, c.sealed, c.state, c.part_rows, c.time_from, c.time_to
         FROM archive_catalog_fts f JOIN archive_catalog c ON c.rowid = f.rowid
         WHERE archive_catalog_fts MATCH ? AND c.kind = 'cold-session' AND c.state <> 'hot' ${where}
         ORDER BY bm25(archive_catalog_fts) LIMIT ?`,
        ...params,
      )
      .map((row) => ({ ...row, sealed: row.sealed === 1 }))
  } catch {
    return []
  } finally {
    db.close()
  }
}

export type DeepHit = {
  part_id: string
  session_id: string
  message_id: string
  project_id: string
  kind: string
  tool_name: string | null
  snippet: string
  score: number
  time_created: number
  file: string
}

// Deep search: full-text search inside the month files of cold sessions, at most
// maxFiles files (SQLite attaches 10 by default), newest first, filtered by time
// and project. Only rows of sessions whose catalogue entry names this file count,
// so stale copies of re-moved sessions never show.
export async function searchDeep(
  filename: string,
  ftsQuery: string,
  input?: { projectID?: string; directory?: string; sessionID?: string; timeAfter?: number; timeBefore?: number; limit?: number; maxFiles?: number; onUnread?: (file: string) => void },
): Promise<DeepHit[]> {
  if (filename === ":memory:" || !ftsQuery || !fs.existsSync(filename)) return []
  const limit = Math.min(input?.limit ?? 10, 50)
  const live = openSqlConn(filename, { readonly: true })
  let files: { file: string }[] = []
  try {
    if (!hasColdTable(live)) return []
    const where: string[] = [`kind = 'cold-session'`, `state <> 'hot'`]
    const params: (string | number)[] = []
    if (input?.projectID) {
      where.push("project_id = ?")
      params.push(input.projectID)
    }
    if (input?.directory !== undefined) {
      where.push("rtrim(directory, '/') = rtrim(?, '/')")
      params.push(input.directory)
    }
    if (input?.sessionID) {
      where.push("session_id = ?")
      params.push(input.sessionID)
    }
    if (input?.timeAfter !== undefined) {
      where.push("COALESCE(time_to, 0) >= ?")
      params.push(input.timeAfter)
    }
    if (input?.timeBefore !== undefined) {
      where.push("COALESCE(time_from, 0) <= ?")
      params.push(input.timeBefore)
    }
    files = live.all<{ file: string }>(
      `SELECT file FROM archive_catalog WHERE ${where.join(" AND ")} GROUP BY file ORDER BY MAX(time_to) DESC LIMIT ?`,
      ...params,
      Math.max(1, Math.min(input?.maxFiles ?? 10, 10)),
    )
  } finally {
    live.close()
  }
  const hits: DeepHit[] = []
  for (const { file } of files) {
    let readable: string
    try {
      readable = await readableFile(filename, file)
    } catch {
      input?.onUnread?.(file)
      continue
    }
    const release = acquireCached(readable)
    const conn = Conn.open(filename, MOVER_BUSY_MS)
    try {
      conn.db.exec("PRAGMA query_only = 1")
      conn.attach(readable, { readonly: true })
      if (!hasTable(conn.db, "history", "cold")) continue
      const where: string[] = []
      const params: (string | number)[] = [ftsQuery, file]
      if (input?.projectID) {
        where.push("h.project_id = ?")
        params.push(input.projectID)
      }
      if (input?.directory !== undefined) {
        where.push("rtrim(c.directory, '/') = rtrim(?, '/')")
        params.push(input.directory)
      }
      if (input?.sessionID) {
        where.push("h.session_id = ?")
        params.push(input.sessionID)
      }
      if (input?.timeAfter !== undefined) {
        where.push("h.time_created >= ?")
        params.push(input.timeAfter)
      }
      if (input?.timeBefore !== undefined) {
        where.push("h.time_created <= ?")
        params.push(input.timeBefore)
      }
      params.push(limit * 4)
      const rows = conn.db.all<Omit<DeepHit, "file">>(
        `SELECT h.part_id, h.session_id, h.message_id, h.project_id, h.kind, h.tool_name, h.time_created,
                snippet(history_idx, 0, '', '', '...', 32) AS snippet, -bm25(history_idx) AS score
         FROM cold.history_idx JOIN cold.history h ON h.rowid = history_idx.rowid
         JOIN main.archive_catalog c ON c.session_id = h.session_id AND c.file = ? AND c.state <> 'hot'
         WHERE history_idx MATCH ? ${where.length ? `AND ${where.join(" AND ")}` : ""}
         ORDER BY bm25(history_idx) LIMIT ?`,
        ...[params[1]!, params[0]!, ...params.slice(2)],
      )
      for (const row of rows) hits.push({ ...row, file })
    } catch {
      input?.onUnread?.(file)
    } finally {
      conn.close()
      release()
    }
  }
  const seen = new Set<string>()
  return hits
    .sort((a, b) => b.score - a.score)
    .filter((hit) => {
      const id = hit.part_id.split("#")[0]!
      if (seen.has(id)) return false
      seen.add(id)
      hit.part_id = id
      return true
    })
    .slice(0, limit)
}

export type Status = {
  dir: string
  files: { file: string; bytes: number; sealed: boolean }[]
  coldBytes: number
  sealedBytes: number
  sessions: Record<string, number>
  rows: number
  bytes: number
  historyRows: number
  backup: BackupRecord | undefined
  backups: ArchiveSeal.BackupEntry[]
  guard: number | undefined
  last: { at: number; status: string; durationMs: number; rowsMoved: number; sessionsMoved: number; remaining: number; error: string | null } | null
  log: { at: number; kind: string; status: string; rows: number; bytes: number; duration_ms: number; max_batch_ms: number; detail: string | null }[]
}

export function status(filename: string): Status {
  const dir = coldDir(filename)
  const files: Status["files"] = []
  try {
    for (const name of fs.readdirSync(dir).sort()) {
      if (!parseSegment(name)) continue
      const file = path.join(dir, name)
      files.push({ file, bytes: fs.statSync(file).size, sealed: isSealed(name) })
    }
  } catch {}
  const result: Status = {
    dir,
    files,
    coldBytes: files.filter((item) => !item.sealed).reduce((total, item) => total + item.bytes, 0),
    sealedBytes: files.filter((item) => item.sealed).reduce((total, item) => total + item.bytes, 0),
    sessions: {},
    rows: 0,
    bytes: 0,
    historyRows: 0,
    backup: readBackupRecord(filename),
    backups: filename === ":memory:" ? [] : ArchiveSeal.verifiedBackups(filename),
    guard: guardVersion(filename),
    last: null,
    log: [],
  }
  if (filename === ":memory:") return result
  const db = openSqlConn(filename, { readonly: true })
  try {
    if (hasColdTable(db)) {
      for (const row of db.all<{ state: string; n: number; r: number; b: number; h: number }>(
        `SELECT state, COUNT(*) AS n, SUM(part_rows) AS r, SUM(part_bytes) AS b, SUM(history_rows) AS h FROM archive_catalog WHERE kind = 'cold-session' GROUP BY state`,
      )) {
        result.sessions[row.state] = row.n
        if (row.state !== "hot") {
          result.rows += row.r ?? 0
          result.bytes += row.b ?? 0
          result.historyRows += row.h ?? 0
        }
      }
    }
    if (hasTable(db, "db_upkeep_log"))
      result.log = db.all(`SELECT at, kind, status, rows, bytes, duration_ms, max_batch_ms, detail FROM db_upkeep_log ORDER BY id DESC LIMIT 5`)
    const lease = db.get<Record<string, number | string | null>>(`SELECT * FROM db_upkeep WHERE id = ?`, LEASE_ID)
    if (lease?.last_run_at)
      result.last = {
        at: Number(lease.last_run_at),
        status: String(lease.last_status ?? "ok"),
        durationMs: Number(lease.last_duration_ms ?? 0),
        rowsMoved: Number(lease.last_rows_removed ?? 0),
        sessionsMoved: Number(lease.last_estimated_rows ?? 0),
        remaining: Number(lease.last_rows_remaining ?? 0),
        error: (lease.last_error as string | null) ?? null,
      }
  } catch {
  } finally {
    db.close()
  }
  return result
}

function coldState(filename: string, sessionID: string) {
  if (!fs.existsSync(filename)) return undefined
  const db = openSqlConn(filename, { readonly: true })
  try {
    if (!hasColdTable(db)) return undefined
    return db.get<{ state: string }>(NEEDS_RESTORE_SQL, sessionID)?.state
  } finally {
    db.close()
  }
}

// Restore on open, for the message and part readers: one primary-key lookup on
// a short read-only connection (0.7 ms measured), no cache, because reading a
// session does not change its time_updated and a mover may take it at any time.
// Returns an error when a cold session could not be restored; callers fail the
// read instead of returning a transcript without parts.
export function ensureHot(filename: string, sessionID: string, now = Date.now()): RestoreResult | undefined {
  if (filename === ":memory:" || !sessionID) return undefined
  let state: string | undefined
  try {
    state = coldState(filename, sessionID)
  } catch (error) {
    return { restored: false, rows: 0, durationMs: 0, error: `cold storage check failed: ${String(error)}` }
  }
  if (!needsRestore(state)) return undefined
  try {
    return restoreSync(filename, sessionID, now)
  } catch (error) {
    return { restored: false, rows: 0, durationMs: 0, error: String(error) }
  }
}

// Its message is written for the user (which file, what to do), so the server's error layer passes it on
// instead of the general "Unexpected server error" (opencode/src/server/routes/instance/httpapi/middleware/error.ts).
export class ColdRestoreError extends Error {
  override readonly name = "ColdRestoreError"
  constructor(sessionID: string, detail: string) {
    super(`Session ${sessionID} is in cold storage and could not be restored: ${detail}`)
  }
}

// Throwing variant for readers: a cold session that cannot be restored fails the read.
export function ensureHotOrThrow(filename: string, sessionID: string) {
  const result = ensureHot(filename, sessionID)
  if (result?.error) throw new ColdRestoreError(sessionID, result.error)
  return result
}

// Paced variant for the server read paths: the JS thread keeps serving while a
// large session comes back.
export async function ensureHotAsync(filename: string, sessionID: string, now = Date.now()) {
  if (filename === ":memory:" || !sessionID) return undefined
  let state: string | undefined
  try {
    state = coldState(filename, sessionID)
  } catch (error) {
    throw new ColdRestoreError(sessionID, `cold storage check failed: ${String(error)}`)
  }
  if (!needsRestore(state)) return undefined
  const result = await restoreAsync(filename, sessionID, now)
  if (result.error) throw new ColdRestoreError(sessionID, result.error)
  return result
}

function sessionOfPart(filename: string, partID: string) {
  const db = openSqlConn(filename, { readonly: true })
  try {
    if (!hasColdTable(db)) return undefined
    const mapped = hasTable(db, "archive_part")
      ? db.get<{ session_id: string }>(
          `SELECT a.session_id FROM archive_part a JOIN archive_catalog c ON c.session_id = a.session_id
           WHERE a.part_id = ? AND c.state IN ('moving', 'cold', 'restoring')`,
          partID,
        )?.session_id
      : undefined
    if (mapped) return mapped
    if (!hasHistory(db)) return undefined
    return db.get<{ session_id: string }>(
      `SELECT h.session_id FROM history_fts h JOIN archive_catalog c ON c.session_id = h.session_id
       WHERE h.part_id = ? AND c.state IN ('moving', 'cold', 'restoring')`,
      partID,
    )?.session_id
  } finally {
    db.close()
  }
}

// Session of a part, for readers that only hold a part id.
export function ensureHotForPart(filename: string, partID: string, now = Date.now()) {
  if (filename === ":memory:") return undefined
  let sessionID: string | undefined
  try {
    sessionID = sessionOfPart(filename, partID)
  } catch {
    return undefined
  }
  return sessionID ? ensureHot(filename, sessionID, now) : undefined
}

export async function ensureHotForPartAsync(filename: string, partID: string, now = Date.now()) {
  if (filename === ":memory:") return undefined
  let sessionID: string | undefined
  try {
    sessionID = sessionOfPart(filename, partID)
  } catch {
    return undefined
  }
  return sessionID ? await ensureHotAsync(filename, sessionID, now) : undefined
}
