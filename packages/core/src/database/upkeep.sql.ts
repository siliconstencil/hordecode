import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

// One row per data home. It carries the single-owner lease and the last
// measured result so `db status` can report upkeep without running it.
export const DbUpkeepTable = sqliteTable("db_upkeep", {
  id: integer().primaryKey(),
  owner: text().notNull(),
  expires_at: integer().notNull(),
  heartbeat_at: integer(),
  last_run_at: integer(),
  last_status: text().$type<"ok" | "partial" | "error">(),
  last_duration_ms: integer(),
  last_rows_removed: integer(),
  last_error: text(),
  vacuum_at: integer(),
  vacuum_duration_ms: integer(),
  busy_count: integer().notNull().default(0),
  cursor_time: integer(),
  cursor_id: text(),
  last_estimated_rows: integer(),
  last_rows_remaining: integer(),
})

export * as DbUpkeepTableNS from "./upkeep.sql"
