import { DatabaseSync } from "node:sqlite"
import fs from "node:fs"
import type { ArchiveDb, ArchiveRow } from "./archive"

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS event_archive (
    id TEXT PRIMARY KEY,
    aggregate_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    type TEXT NOT NULL,
    data TEXT NOT NULL,
    archived_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS event_archive_archived_at_idx ON event_archive(archived_at)`

// Upstream opencode v1.19.6 and MiMo v0.1.11 have no event archive database.
export function archiveHasRowsBefore(path: string, cutoff: number): boolean {
  if (path === ":memory:" || !fs.existsSync(path)) return false
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const row = db.prepare("SELECT 1 AS ok FROM event_archive WHERE archived_at < ? LIMIT 1").get(cutoff)
    return row != null
  } catch {
    return false
  } finally {
    db.close()
  }
}

// Upstream opencode v1.19.6 and MiMo v0.1.11 have no event archive database.
export function readArchiveRows(path: string, aggregateIDs: string[]): ArchiveRow[] {
  if (path === ":memory:" || aggregateIDs.length === 0 || !fs.existsSync(path)) return []
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return db
      .prepare(
        "SELECT id, aggregate_id, seq, type, data FROM event_archive WHERE aggregate_id IN (SELECT value FROM json_each(?)) ORDER BY aggregate_id, seq",
      )
      .all(JSON.stringify(aggregateIDs)) as unknown as ArchiveRow[]
  } catch {
    return []
  } finally {
    db.close()
  }
}

// Parameters cast to `never[]`: node:sqlite versions differ in the exported type names
// for bound values. never can be assigned to any tuple parameter, avoiding dependence
// on the specific exported name.
export function openArchive(path: string): ArchiveDb {
  const db = new DatabaseSync(path)
  try {
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("PRAGMA synchronous = FULL")
    db.exec(SCHEMA)
  } catch (error) {
    db.close()
    throw error
  }
  if (path !== ":memory:") {
    try {
      fs.chmodSync(path, 0o600)
    } catch {}
  }
  return {
    exec: (statement) => db.exec(statement),
    run: (statement, ...params) => Number(db.prepare(statement).run(...(params as never[])).changes),
    close: () => db.close(),
  }
}
