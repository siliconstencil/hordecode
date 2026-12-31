// Ported from MiMo v0.1.16 history/chunk-write.ts:9-51.
import { and, eq, gte, lt, or } from "drizzle-orm"
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core"
import { HistoryFtsTable } from "./fts.sql"
import { basePartId } from "./chunk"

type DbLike = Pick<BaseSQLiteDatabase<"sync", unknown>, "select" | "insert" | "delete">

/** Binary prefix range uses the primary-key index; '_' and '%' remain literal. */
export function chunkRowFilter(partId: string) {
  const base = basePartId(partId)
  return or(
    eq(HistoryFtsTable.part_id, base),
    and(gte(HistoryFtsTable.part_id, base + "#"), lt(HistoryFtsTable.part_id, base + "$")),
  )!
}

export function deleteHistoryRows(db: DbLike, partId: string) {
  db.delete(HistoryFtsTable).where(chunkRowFilter(partId)).run()
}

// metadata-only part updates (prune sets state.time.compacted)
// re-extract the same body. An UPDATE on history_fts fires the FTS5 update
// trigger and re-tokenizes the whole body even when nothing searchable changed.
// Treat an unchanged row as a no-op so a prune pass takes no FTS write at all.
// Upstream MiMo v0.1.16 history/chunk-write.ts:9-51 rewrites unconditionally;
// this guard is fork-only.
function unchanged(db: DbLike, input: { part_id: string; kind: string; tool_name: string | null; body: string; body_idx?: string }) {
  const base = basePartId(input.part_id)
  const bodyIdx = input.body_idx ?? input.body
  if (basePartId(base) !== base) return false
  const rows = db
    .select({
      part_id: HistoryFtsTable.part_id,
      body: HistoryFtsTable.body,
      body_idx: HistoryFtsTable.body_idx,
      kind: HistoryFtsTable.kind,
      tool_name: HistoryFtsTable.tool_name,
    })
    .from(HistoryFtsTable)
    .where(chunkRowFilter(input.part_id))
    .all()
  const row = rows[0]
  return (
    rows.length === 1 &&
    row!.part_id === base &&
    row!.body === input.body &&
    row!.body_idx === bodyIdx &&
    row!.kind === input.kind &&
    (row!.tool_name ?? null) === (input.tool_name ?? null)
  )
}

/**
 * Single write path for history FTS. The preview and CJK segmentation are
 * applied in extract(); write the body lossless and body_idx as the search form.
 */
export function upsertHistoryBody(
  db: DbLike,
  input: {
    part_id: string
    session_id: string
    message_id: string
    project_id: string
    kind: string
    tool_name: string | null
    body: string
    body_idx?: string
    time_created: number
  },
) {
  const base = basePartId(input.part_id)
  if (unchanged(db, input)) return
  deleteHistoryRows(db, base)
  const data = { ...input, part_id: base, body_idx: input.body_idx ?? input.body }
  db.insert(HistoryFtsTable).values(data).onConflictDoUpdate({ target: HistoryFtsTable.part_id, set: data }).run()
}
