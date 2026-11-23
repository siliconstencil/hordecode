import { sql } from "drizzle-orm"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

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

export type PeerMessageState = "queued" | "delivering" | "delivered" | "held" | "refused" | "expired" | "failed"

// XH slice 1: durable envelope between two instances that share this database.
// The row is the delivery contract: state says how far it got, and the partial
// unique index makes (receiver, sender, message_id) accepted exactly once even
// when two drains race or a sender retries after a crash.
export const PeerMessageTable = sqliteTable(
  "peer_message",
  {
    id: text().primaryKey(),
    message_id: text().notNull(),
    conversation_id: text(),
    reply_to: text(),
    receiver_session_id: text().notNull(),
    receiver_instance_id: text().notNull(),
    receiver_directory: text().notNull(),
    sender_instance_id: text().notNull(),
    sender_directory: text().notNull(),
    sender_session_id: text(),
    sender_name: text(),
    body: text().notNull(),
    state: text().notNull().$type<PeerMessageState>(),
    claim_id: text(),
    claimed_at: integer(),
    delivered_at: integer(),
    expires_at: integer().notNull(),
    hop: integer().notNull().default(0),
    created_at: integer().notNull(),
  },
  (t) => [
    uniqueIndex("peer_message_dedup_idx")
      .on(t.receiver_session_id, t.sender_instance_id, t.message_id)
      .where(sql`state <> 'failed'`),
    index("peer_message_receiver_state_idx").on(t.receiver_session_id, t.state, t.id),
    index("peer_message_directory_state_idx").on(t.receiver_directory, t.state),
    index("peer_message_created_idx").on(t.created_at),
  ],
)

export type PeerMessageRow = typeof PeerMessageTable.$inferSelect

export type PeerAuditAction =
  | "send"
  | "dedup"
  | "deliver"
  | "refuse"
  | "hold"
  | "expire"
  | "sweep"
  | "receipt"

// XH slice 1: one row per accountability-relevant decision. Body text never
// lands here, only the reason string and the directory pair.
export const PeerAuditTable = sqliteTable(
  "peer_audit",
  {
    id: text().primaryKey(),
    at: integer().notNull(),
    instance_id: text().notNull(),
    peer_id: text(),
    action: text().notNull().$type<PeerAuditAction>(),
    directory: text(),
    reason: text(),
  },
  (t) => [index("peer_audit_at_idx").on(t.at), index("peer_audit_instance_idx").on(t.instance_id, t.at)],
)

export type PeerAuditRow = typeof PeerAuditTable.$inferSelect

export * as PeerSql from "./sql"
