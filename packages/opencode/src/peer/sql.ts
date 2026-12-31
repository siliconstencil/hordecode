import { sql } from "drizzle-orm"
import { index, integer, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"

// One row per live Hordecode process that shares this data home.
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

// Durable envelope between two instances that share this database.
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
    // Hordecode-own: sender identity that survives process restarts (session id
    // or directory); the dedup index is keyed on it, not on the instance id.
    sender_key: text(),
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
      .on(t.receiver_session_id, t.sender_key, t.message_id)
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

// One row per accountability-relevant decision. Body text never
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

export type PeerLane = "ask" | "send" | "peer"

export type PeerExchangeState = "pending" | "running" | "delivered" | "completed" | "failed" | "refused" | "cancelled"

// Hordecode-own (peer visibility): one row per cross-session message, on any lane. It is the audit record and
// the shared-database signal the receiver's process watches. Message text is not kept: `preview` holds it only
// while the receiver's user decides, `text_hash` and `text_length` stay.
export const PeerExchangeTable = sqliteTable(
  "peer_exchange",
  {
    id: text().primaryKey(),
    rev: integer().notNull().default(0),
    lane: text().notNull().$type<PeerLane>(),
    state: text().notNull().$type<PeerExchangeState>(),
    from_session_id: text(),
    from_name: text(),
    from_instance_id: text().notNull(),
    from_directory: text().notNull(),
    to_session_id: text().notNull(),
    to_name: text(),
    to_directory: text().notNull(),
    child_session_id: text(),
    ref_id: text(),
    part_id: text(),
    preview: text(),
    text_hash: text().notNull(),
    text_length: integer().notNull(),
    reply_length: integer(),
    tools: text(),
    result: text(),
    cost: real(),
    cancel_requested: integer().notNull().default(0),
    created_at: integer().notNull(),
    finished_at: integer(),
  },
  (t) => [
    index("peer_exchange_directory_idx").on(t.to_directory, t.created_at),
    index("peer_exchange_to_idx").on(t.to_session_id, t.state),
    index("peer_exchange_child_idx").on(t.child_session_id),
  ],
)

export type PeerExchangeRow = typeof PeerExchangeTable.$inferSelect

export type PeerAskState = "pending" | "allowed" | "refused" | "closed"

// Hordecode-own (peer relay): a permission ask of a turn that runs in the sender's process, waiting for the
// receiver's user. The displayed text is cleared once the ask is settled.
export const PeerAskTable = sqliteTable(
  "peer_ask",
  {
    id: text().primaryKey(),
    exchange_id: text().notNull(),
    from_instance_id: text().notNull(),
    permission: text().notNull(),
    patterns: text().notNull(),
    metadata: text().notNull(),
    state: text().notNull().$type<PeerAskState>(),
    claimed_by: text(),
    created_at: integer().notNull(),
  },
  (t) => [index("peer_ask_exchange_idx").on(t.exchange_id, t.state)],
)

export type PeerAskRow = typeof PeerAskTable.$inferSelect

// Hordecode-own (peer addressing, D8): the instance that last ran a turn in a session. A sender that knows only a
// session id resolves the live instance from it; run-state rows cannot serve because they are deleted on idle.
// Last writer wins; rows whose instance row is pruned are pruned with it.
export const PeerSessionTable = sqliteTable(
  "peer_session",
  {
    session_id: text().primaryKey(),
    instance_id: text().notNull(),
    directory: text().notNull(),
    at: integer().notNull(),
  },
  (t) => [index("peer_session_instance_idx").on(t.instance_id, t.at)],
)

export type PeerSessionRow = typeof PeerSessionTable.$inferSelect

export * as PeerSql from "./sql"
