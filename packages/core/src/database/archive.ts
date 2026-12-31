// Runtime-agnostic append-only archive writer for event rows removed by retention.
// The concrete implementation is selected by the "#archive" conditional import
// in package.json -- bun:sqlite under Bun, node:sqlite under Node/Electron.
export type ArchiveRow = {
  id: string
  aggregate_id: string
  seq: number
  type: string
  data: string
}

export type ArchiveDb = {
  exec: (sql: string) => void
  run: (sql: string, ...params: unknown[]) => number
  close: () => void
}

export function archivePath(filename: string) {
  if (filename.endsWith(".db")) return `${filename.slice(0, -3)}-archive.db`
  return `${filename}-archive.db`
}

export function archiveRows(db: ArchiveDb, rows: ArchiveRow[], archivedAt: number) {
  if (rows.length === 0) return 0
  db.exec("BEGIN IMMEDIATE")
  const inserted = rows.reduce(
    (total, row) =>
      total +
      db.run(
        "INSERT OR IGNORE INTO event_archive (id, aggregate_id, seq, type, data, archived_at) VALUES (?, ?, ?, ?, ?, ?)",
        row.id,
        row.aggregate_id,
        row.seq,
        row.type,
        row.data,
        archivedAt,
      ),
    0,
  )
  db.exec("COMMIT")
  return inserted
}

// Upstream opencode v1.19.6 and MiMo v0.1.11 have no event archive database.
export function pruneArchive(db: ArchiveDb, cutoff: number, limit: number) {
  return db.run(
    "DELETE FROM event_archive WHERE rowid IN (SELECT rowid FROM event_archive WHERE archived_at < ? LIMIT ?)",
    cutoff,
    limit,
  )
}

export { archiveHasRowsBefore, openArchive, readArchiveRows } from "#archive"
