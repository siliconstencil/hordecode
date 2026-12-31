import { createHash } from "node:crypto"
import { and, desc, eq, or, sql } from "drizzle-orm"
import { Effect } from "effect"
import { ulid } from "ulid"
import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
import { Database } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { PeerExchangeTable } from "./sql"
import type { PeerExchangeRow, PeerExchangeState, PeerLane, PeerMessageRow } from "./sql"
import { realDirectory } from "./policy"

export type InboundMode = "ask" | "auto" | "deny"

// How long a message waits for the receiver's user before it is refused.
export const APPROVAL_MS = 5 * 60 * 1000

// Hordecode-own (writer gate): every exchange write waits for open Effect-client transactions to finish
// (core/database/writer-gate.ts) so a busy write lock yields the JS thread instead of blocking it.
const write = <A>(tag: string, body: () => A): Effect.Effect<A> =>
  waitWriterIdle(`peer.exchange.${tag}`).pipe(Effect.andThen(Effect.sync(body)))

export function inboundMode(configured: InboundMode | undefined, from: string, to: string): InboundMode {
  return configured ?? (realDirectory(from) === realDirectory(to) ? "auto" : "ask")
}

function chain(sessionID: string): string[] {
  const seen: string[] = []
  let cursor: string | null = sessionID
  while (cursor && !seen.includes(cursor)) {
    seen.push(cursor)
    const row: { parent: string | null } | undefined = Database.use((db) =>
      db
        .select({ parent: SessionTable.parent_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, cursor as SessionID))
        .get(),
    )
    cursor = row?.parent ?? null
  }
  return seen
}

// The session, or an ancestor, is an answering fork spawned on behalf of another session.
export function isForkSession(sessionID: string): boolean {
  return chain(sessionID).some(
    (id) =>
      Database.use((db) =>
        db
          .select({ id: PeerExchangeTable.id })
          .from(PeerExchangeTable)
          .where(eq(PeerExchangeTable.child_session_id, id))
          .get(),
      ) !== undefined,
  )
}

// The exchange a detached peer turn works for: an answering fork by its spawned session, a `session send` turn by
// the session it was sent to.
export function detachedFor(sessionID: string): PeerExchangeRow | undefined {
  for (const id of chain(sessionID)) {
    const found = Database.use((db) =>
      db
        .select()
        .from(PeerExchangeTable)
        .where(
          or(
            eq(PeerExchangeTable.child_session_id, id),
            and(
              eq(PeerExchangeTable.to_session_id, id),
              eq(PeerExchangeTable.lane, "send"),
              eq(PeerExchangeTable.state, "delivered"),
            ),
          ),
        )
        .orderBy(desc(PeerExchangeTable.id))
        .get(),
    )
    if (found) return found
  }
  return undefined
}

export function create(input: {
  lane: PeerLane
  state: PeerExchangeState
  fromSessionID?: string
  fromName?: string
  fromInstanceID: string
  fromDirectory: string
  toSessionID: string
  toName?: string
  toDirectory: string
  text: string
  refID?: string
  result?: string
}): Effect.Effect<PeerExchangeRow> {
  const row = {
    id: ulid(),
    rev: 0,
    lane: input.lane,
    state: input.state,
    from_session_id: input.fromSessionID ?? null,
    from_name: input.fromName ?? null,
    from_instance_id: input.fromInstanceID,
    from_directory: input.fromDirectory,
    to_session_id: input.toSessionID,
    to_name: input.toName ?? null,
    to_directory: input.toDirectory,
    child_session_id: null,
    ref_id: input.refID ?? null,
    part_id: null,
    preview: input.state === "pending" ? input.text : null,
    text_hash: createHash("sha256").update(input.text).digest("hex"),
    text_length: input.text.length,
    reply_length: null,
    tools: null,
    result: input.result ?? null,
    cost: null,
    cancel_requested: 0,
    created_at: Date.now(),
    finished_at: input.state === "refused" ? Date.now() : null,
  }
  return write("create", () => {
    Database.use((db) => db.insert(PeerExchangeTable).values(row).run())
    return row
  })
}

export function get(id: string): PeerExchangeRow | undefined {
  return Database.use((db) => db.select().from(PeerExchangeTable).where(eq(PeerExchangeTable.id, id)).get())
}

export function byRef(refID: string): PeerExchangeRow | undefined {
  return Database.use((db) => db.select().from(PeerExchangeTable).where(eq(PeerExchangeTable.ref_id, refID)).get())
}

export function title(sessionID: string | null | undefined): string | undefined {
  if (!sessionID) return undefined
  return Database.use((db) =>
    db
      .select({ title: SessionTable.title })
      .from(SessionTable)
      .where(eq(SessionTable.id, sessionID as SessionID))
      .get(),
  )?.title
}

// The record of one peer_send row on the receiving side.
export function peerRecord(
  row: PeerMessageRow,
  state: PeerExchangeState,
  result?: string,
): Effect.Effect<PeerExchangeRow> {
  return create({
    lane: "peer",
    state,
    fromSessionID: row.sender_session_id ?? undefined,
    fromName: title(row.sender_session_id) ?? row.sender_name ?? undefined,
    fromInstanceID: row.sender_instance_id,
    fromDirectory: row.sender_directory,
    toSessionID: row.receiver_session_id,
    toName: title(row.receiver_session_id),
    toDirectory: realDirectory(row.receiver_directory),
    text: row.body,
    refID: row.id,
    result,
  })
}

export function update(id: string, values: Partial<Omit<PeerExchangeRow, "id" | "rev">>): Effect.Effect<void> {
  return write("update", () => {
    Database.use((db) =>
      db
        .update(PeerExchangeTable)
        .set({ ...values, rev: sql`${PeerExchangeTable.rev} + 1` })
        .where(eq(PeerExchangeTable.id, id))
        .run(),
    )
  })
}

// The receiver's user answers. Only the first answer on a still pending row counts.
export function decide(id: string, allowed: boolean): Effect.Effect<void> {
  return write("decide", () => {
    Database.use((db) =>
      db
        .update(PeerExchangeTable)
        .set({
          state: allowed ? "running" : "refused",
          result: allowed ? null : "refused by the receiving user",
          preview: null,
          finished_at: allowed ? null : Date.now(),
          rev: sql`${PeerExchangeTable.rev} + 1`,
        })
        .where(and(eq(PeerExchangeTable.id, id), eq(PeerExchangeTable.state, "pending")))
        .run(),
    )
  })
}

// The sender went away (abort or exit) before the exchange finished.
export function abandon(id: string, reason: string): Effect.Effect<void> {
  return write("abandon", () => {
    Database.use((db) =>
      db
        .update(PeerExchangeTable)
        .set({
          state: "cancelled",
          result: reason,
          preview: null,
          finished_at: Date.now(),
          rev: sql`${PeerExchangeTable.rev} + 1`,
        })
        .where(
          and(
            eq(PeerExchangeTable.id, id),
            or(eq(PeerExchangeTable.state, "pending"), eq(PeerExchangeTable.state, "running")),
          ),
        )
        .run(),
    )
  })
}

// The receiver's user interrupts: every exchange still open against this session is asked to stop.
export function cancelFor(sessionID: string): Effect.Effect<void> {
  return write("cancelFor", () => {
    Database.use((db) =>
      db
        .update(PeerExchangeTable)
        .set({ cancel_requested: 1, rev: sql`${PeerExchangeTable.rev} + 1` })
        .where(
          and(
            eq(PeerExchangeTable.to_session_id, sessionID),
            or(
              eq(PeerExchangeTable.state, "pending"),
              eq(PeerExchangeTable.state, "running"),
              and(eq(PeerExchangeTable.lane, "send"), eq(PeerExchangeTable.state, "delivered")),
            ),
          ),
        )
        .run(),
    )
  })
}

export function list(input: { sessionID?: string; limit?: number } = {}): PeerExchangeRow[] {
  return Database.use((db) =>
    db
      .select()
      .from(PeerExchangeTable)
      .where(
        input.sessionID
          ? or(
              eq(PeerExchangeTable.from_session_id, input.sessionID),
              eq(PeerExchangeTable.to_session_id, input.sessionID),
            )
          : undefined,
      )
      .orderBy(desc(PeerExchangeTable.id))
      .limit(input.limit ?? 50)
      .all(),
  )
}

export * as PeerExchange from "./exchange"
