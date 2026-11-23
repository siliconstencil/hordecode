import { sql } from "drizzle-orm"
import { eq } from "drizzle-orm"
import { Database } from "@opencode-ai/core/storage"
import { MessageTable, PartTable } from "@opencode-ai/core/session/sql"
import type { MessageID } from "@opencode-ai/core/session/schema"

// XH slice 3 (authority): a turn whose triggering user message is a peer row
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

export function isPeerOriginWith(db: Db, sessionID: string, assistantMessageID?: string): boolean {
  let userID = assistantMessageID
  if (userID) {
    const row = db
      .select({ data: MessageTable.data, session: MessageTable.session_id })
      .from(MessageTable)
      .where(eq(MessageTable.id, userID as MessageID))
      .get()
    if (!row || row.session !== sessionID) return false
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
  if (!userID) return false
  const user = db
    .select({ session: MessageTable.session_id })
    .from(MessageTable)
    .where(eq(MessageTable.id, userID as MessageID))
    .get()
  if (!user || user.session !== sessionID) return false
  const parts = db
    .select({ data: PartTable.data })
    .from(PartTable)
    .where(eq(PartTable.message_id, userID as MessageID))
    .all()
  return parts.some((part) => read(part.data)?.metadata?.peer === PEER_MARKER)
}

export function isPeerOrigin(sessionID: string, assistantMessageID?: string): boolean {
  try {
    return Database.use((db) => isPeerOriginWith(db, sessionID, assistantMessageID))
  } catch {
    return false
  }
}
