import { Effect } from "effect"
import { Database, eq } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { Tool } from "@/tool/tool"
import type { SessionID } from "./schema"

// Hordecode-own (consent boundary): an agent reaches a conversation it did not start only when its user agreed. The
// answer to `session ask` can carry that conversation's content to another model and provider, and a peer message can
// start work there. No reference: opencode 1.19.6 and MiMo 0.1.12 have no channel between root sessions.
export const PERMISSION = "session_contact"

/** The top of a session's parent chain. */
export function rootOf(sessionID: string): string {
  let current = sessionID
  for (let hop = 0; hop < 16; hop++) {
    const row = Database.use((db) =>
      db
        .select({ parent_id: SessionTable.parent_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, current as SessionID))
        .get(),
    )
    if (!row?.parent_id) return current
    current = row.parent_id
  }
  return current
}

export function titleOf(sessionID: string): string | undefined {
  return Database.use((db) =>
    db.select({ title: SessionTable.title }).from(SessionTable).where(eq(SessionTable.id, sessionID as SessionID)).get(),
  )?.title
}

/**
 * Asks the user of the calling session before the first contact with another session tree. The pattern names both
 * trees, so "always" covers this pair only, although approvals are held per process.
 */
export const ask = (
  ctx: Pick<Tool.Context, "ask">,
  input: { from: string; to: string; title?: string; directory?: string; action: "ask" | "send"; text: string },
) => {
  if (input.from === input.to) return Effect.void
  const pattern = `${input.from}:${input.to}`
  return ctx.ask({
    permission: PERMISSION,
    patterns: [pattern],
    always: [pattern],
    metadata: {
      action: input.action,
      to: input.to,
      title: input.title ?? "",
      directory: input.directory ?? "",
      text: input.text,
    },
  })
}

export * as SessionContact from "./contact"
