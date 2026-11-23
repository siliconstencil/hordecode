import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core"

// XH slice 0: one row per live Hordecode process that shares this data home.
// The row replaces the peer/1 registration file: discovery is a SELECT and
// liveness is a heartbeat age, both of which any instance can already read.
export const PeerInstanceTable = sqliteTable(
  "peer_instance",
  {
    id: text().primaryKey(),
    pid: integer().notNull(),
    directory: text().notNull(),
    protocol: text().notNull(),
    version: text().notNull(),
    started_at: integer().notNull(),
    heartbeat_at: integer().notNull(),
    state: text().notNull().$type<"active" | "stale" | "stopped">(),
  },
  (t) => [
    index("peer_instance_heartbeat_idx").on(t.heartbeat_at),
    index("peer_instance_directory_idx").on(t.directory, t.state),
  ],
)

export type PeerInstanceRow = typeof PeerInstanceTable.$inferSelect

export * as PeerSql from "./sql"
