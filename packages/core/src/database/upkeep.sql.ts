import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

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
  last_full_pass_at: integer(),
})

// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no archive tiers.
// One row per archived unit. For kind 'cold-session' (id = session_id) the state is
// moving (copy verified, hot rows being removed), cold (all parts and history rows in
// the cold file), restoring (being copied back) or hot (restored; restored_at set).
// sealed = 1 when the file is a closed month compressed to <month>.db.zst.
export const ArchiveCatalogTable = sqliteTable(
  "archive_catalog",
  {
  id: text().primaryKey(),
  kind: text().notNull().default("cold-session"),
  session_id: text().unique(),
  file: text().notNull(),
  sealed: integer().notNull().default(0),
  state: text().$type<"moving" | "cold" | "restoring" | "hot">().notNull(),
  part_rows: integer().notNull().default(0),
  part_bytes: integer().notNull().default(0),
  history_rows: integer().notNull().default(0),
  hash: text(),
  session_time_updated: integer().notNull().default(0),
  project_id: text(),
  directory: text(),
  parent_id: text(),
  title: text().notNull().default(""),
  topics: text().notNull().default(""),
  time_from: integer(),
  time_to: integer(),
  moved_at: integer(),
  restored_at: integer(),
  },
  (table) => [index("archive_catalog_state_idx").on(table.state)],
)

// Part id -> session of a cold session, for readers that only hold a part id.
export const ArchivePartTable = sqliteTable(
  "archive_part",
  {
    part_id: text().primaryKey(),
    session_id: text().notNull(),
  },
  (table) => [index("archive_part_session_idx").on(table.session_id)],
)

// One row per upkeep pass that did or attempted work (backup, cold, seal).
export const DbUpkeepLogTable = sqliteTable("db_upkeep_log", {
  id: integer().primaryKey({ autoIncrement: true }),
  at: integer().notNull(),
  kind: text().notNull(),
  status: text().notNull(),
  rows: integer().notNull().default(0),
  bytes: integer().notNull().default(0),
  duration_ms: integer().notNull().default(0),
  max_batch_ms: integer().notNull().default(0),
  detail: text(),
})

export * as DbUpkeepTableNS from "./upkeep.sql"
