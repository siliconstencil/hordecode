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
  },
  (table) => [
    index("memory_fts_scope_idx").on(table.scope, table.scope_id),
    index("memory_fts_type_idx").on(table.type),
  ],
)
