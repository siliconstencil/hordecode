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
  deleteHistoryRows(db, base)
  const data = { ...input, part_id: base, body_idx: input.body_idx ?? input.body }
  db.insert(HistoryFtsTable).values(data).onConflictDoUpdate({ target: HistoryFtsTable.part_id, set: data }).run()
}
