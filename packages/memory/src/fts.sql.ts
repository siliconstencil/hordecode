import { sqliteTable, text, integer, index, blob } from "drizzle-orm/sqlite-core"

export const MemoryFtsTable = sqliteTable(
  "memory_fts",
  {
    id: integer().primaryKey({ autoIncrement: true }),
    path: text().notNull().unique(),
    scope: text().notNull(),
    scope_id: text().notNull().default(""),
    type: text().notNull(),
    body: text().notNull(),
    // Search representation: Han isolated for unicode61 phrases (CJK recall).
    body_idx: text().notNull().default(""),
    fingerprint: text().notNull(),
    last_indexed_at: integer().notNull(),
    embedding: blob({ mode: "buffer" }),
    embedding_stale: integer().notNull().default(0),
    embedding_model: text(),
    // Hordecode-own: recall record; retention never removes recently used rows.
    hit_count: integer().notNull().default(0),
    last_hit_at: integer(),
  },
  (table) => [
    index("memory_fts_scope_idx").on(table.scope, table.scope_id),
    index("memory_fts_type_idx").on(table.type),
  ],
)

// Upstream opencode v1.19.6 has no memory FTS state table; the
// fork's initFts() state tracks the FTS schema version and backfill latch.
export const MemoryFtsStateTable = sqliteTable("memory_fts_state", {
  id: integer().primaryKey(),
  version: integer().notNull(),
  backfill_done: integer().notNull().default(0),
})
