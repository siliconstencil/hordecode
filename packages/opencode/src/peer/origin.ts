import { sql } from "drizzle-orm"
import { eq } from "drizzle-orm"
import { Database } from "@opencode-ai/core/storage"
import { MessageTable, PartTable } from "@opencode-ai/core/session/sql"
import type { MessageID } from "@opencode-ai/core/session/schema"
import { PeerExchange } from "./exchange"

// A turn whose triggering user message is a peer row
// runs with reduced authority. The link is exact, not heuristic: the session
// loop sets `parentID` on every assistant message to the user message it
// answers, and the peer drain marks its synthetic part with `metadata.peer`.
// A message id is absent only for asks outside a tool call, where the newest
// user message is the only available answer.
const PEER_MARKER = "peer-db/1"

type Db = Parameters<Parameters<typeof Database.use>[0]>[0]

function read(value: unknown): Record<string, any> | undefined {
  if (!value) return undefined
  if (typeof value === "string") {
    try {
      return JSON.parse(value)
    } catch {
      return undefined
    }
  }
  return value as Record<string, any>
}

export function peerLaneWith(db: Db, sessionID: string, assistantMessageID?: string): "send" | "peer" | undefined {
  let userID = assistantMessageID
  if (userID) {
    const row = db
      .select({ data: MessageTable.data, session: MessageTable.session_id })
      .from(MessageTable)
      .where(eq(MessageTable.id, userID as MessageID))
      .get()
    if (!row || row.session !== sessionID) return undefined
    const parent = read(row.data)?.parentID
    userID = typeof parent === "string" ? parent : undefined
  }
  if (!userID) {
    const newest = db
      .select({ id: MessageTable.id })
      .from(MessageTable)
      .where(
        sql`json_extract(${MessageTable.data}, '$.role') = 'user' AND ${MessageTable.session_id} = ${sessionID}`,
      )
      .orderBy(sql`${MessageTable.time_created} DESC, ${MessageTable.id} DESC`)
      .limit(1)
      .get()
    userID = newest?.id
  }
  if (!userID) return undefined
  const user = db
    .select({ session: MessageTable.session_id, created: MessageTable.time_created })
    .from(MessageTable)
    .where(eq(MessageTable.id, userID as MessageID))
    .get()
  if (!user || user.session !== sessionID) return undefined
  // Hordecode-own: a background notification, a compaction or a checkpoint message is not the user speaking, so a
  // peer turn stays a peer turn across it. Walk back to the last message a person or a peer wrote.
  let cursor = { id: userID, created: user.created }
  for (;;) {
    const parts = db
      .select({ data: PartTable.data })
      .from(PartTable)
      .where(eq(PartTable.message_id, cursor.id as MessageID))
      .all()
      .map((part) => read(part.data))
    const peer = parts.find((data) => data?.metadata?.peer === PEER_MARKER)
    if (peer) return peer.metadata.peer_lane === "send" ? "send" : "peer"
    if (parts.some((data) => (data?.type === "text" && !data.synthetic && !data.ignored) || data?.type === "file"))
      return undefined
    const previous = db
      .select({ id: MessageTable.id, created: MessageTable.time_created })
      .from(MessageTable)
      .where(
        sql`json_extract(${MessageTable.data}, '$.role') = 'user' AND ${MessageTable.session_id} = ${sessionID}
          AND (${MessageTable.time_created} < ${cursor.created}
            OR (${MessageTable.time_created} = ${cursor.created} AND ${MessageTable.id} < ${cursor.id}))`,
      )
      .orderBy(sql`${MessageTable.time_created} DESC, ${MessageTable.id} DESC`)
      .limit(1)
      .get()
    if (!previous) return undefined
    cursor = previous
  }
}

export function isPeerOriginWith(db: Db, sessionID: string, assistantMessageID?: string): boolean {
  return peerLaneWith(db, sessionID, assistantMessageID) !== undefined
}

// A turn whose asks cannot reach the receiver's user: an answering fork, or a `session send` turn that runs in
// the sender's process.
export function isDetachedPeer(sessionID: string, assistantMessageID?: string): boolean {
  try {
    if (PeerExchange.isForkSession(sessionID)) return true
    return Database.use((db) => peerLaneWith(db, sessionID, assistantMessageID)) === "send"
  } catch {
    return false
  }
}

export function isPeerOrigin(sessionID: string, assistantMessageID?: string): boolean {
  try {
    if (PeerExchange.isForkSession(sessionID)) return true
    return Database.use((db) => isPeerOriginWith(db, sessionID, assistantMessageID))
  } catch {
    return false
  }
}
