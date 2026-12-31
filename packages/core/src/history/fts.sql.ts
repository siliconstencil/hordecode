import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

export const HistoryFtsTable = sqliteTable(
  "history_fts",
  {
    part_id: text().primaryKey(),
    session_id: text().notNull(),
    message_id: text().notNull(),
    project_id: text().notNull(),
    kind: text().notNull(),
    tool_name: text(),
    body: text().notNull(),
    // Search representation: Han isolated for unicode61 phrases (MG2-C1).
    body_idx: text().notNull().default(""),
    time_created: integer().notNull(),
  },
  (t) => [
    index("history_fts_session_idx").on(t.session_id, t.time_created),
    index("history_fts_project_idx").on(t.project_id, t.time_created),
    index("history_fts_message_idx").on(t.message_id),
  ],
)

// Resumable CJK index rebuild state. Cursor and body_idx writes commit together.
export const HistoryIndexMigrationTable = sqliteTable("history_index_migration", {
  version: integer().primaryKey(),
  phase: text({ enum: ["clean", "repair", "finalize", "done", "failed"] }).notNull(),
  cursor: integer().notNull().default(0),
  fts_end: integer().notNull().default(0),
  part_end: integer().notNull().default(0),
})
