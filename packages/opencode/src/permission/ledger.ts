import { Cause, Effect } from "effect"
import { monotonicFactory } from "ulid"
import { Database, desc, eq, sql } from "@opencode-ai/core/storage"
import { waitIdle } from "@opencode-ai/core/database/writer-gate"
import { PermissionLedgerTable } from "@opencode-ai/core/session/permission.sql"
import { PermissionAudit } from "./audit"

// Hordecode-own (consent ledger): every question that reached the user and how it ended, every withdrawn approval and
// every switch of auto-approve. It is a record, never a grant: no decision reads it. The optional audit log
// (./audit.ts) lists every rule evaluation; this lists consent only, so it stays small and is always on.

/**
 * Who ended the question.
 * user: a reply of a client; auto_mode: the client or the server answered because auto-approve is on;
 * no_user: a run without a person refused it; same_answer: an "always" for the same pattern covered it;
 * tree_rejected: another question of the same session tree was rejected; parent_agent: `session approve` or a grant;
 * turn_stopped: the turn ended first; timeout: nobody answered in time.
 */
export type By =
  | "user"
  | "auto_mode"
  | "no_user"
  | "same_answer"
  | "tree_rejected"
  | "parent_agent"
  | "turn_stopped"
  | "timeout"

export type Entry = {
  kind: "answer" | "withdrawn" | "mode"
  answer: "once" | "always" | "reject" | "withdrawn" | "on" | "off"
  by: By
  directory: string
  permission: string
  patterns: readonly string[]
  sessionID?: string
  rootID?: string
  messageID?: string
  askedAt?: number
  note?: string
}

export type Row = typeof PermissionLedgerTable.$inferSelect

// About 0.4 KB a row: 4 MB at most.
export const KEEP = 10_000
const TRIM_EVERY = 200
const PATTERNS = 20
let written = 0
// Rows of one millisecond keep their order.
const ulid = monotonicFactory()

export const record = (entry: Entry): Effect.Effect<void> =>
  waitIdle("permission.ledger").pipe(
    Effect.andThen(
      Effect.sync(() => {
        Database.use((db) => {
          db.insert(PermissionLedgerTable)
            .values({
              id: ulid(),
              time: Date.now(),
              asked_at: entry.askedAt,
              kind: entry.kind,
              session_id: entry.sessionID,
              root_id: entry.rootID,
              message_id: entry.messageID,
              directory: entry.directory,
              permission: entry.permission,
              patterns: entry.patterns.slice(0, PATTERNS).map(PermissionAudit.loggable),
              answer: entry.answer,
              decided_by: entry.by,
              note: entry.note ? PermissionAudit.loggable(entry.note) : undefined,
            })
            .run()
          if (written++ % TRIM_EVERY === 0)
            db.run(
              sql`DELETE FROM ${PermissionLedgerTable} WHERE time < (SELECT time FROM ${PermissionLedgerTable} ORDER BY time DESC LIMIT 1 OFFSET ${KEEP})`,
            )
        })
      }),
    ),
    // The answer stands without its record; the gap is logged.
    Effect.catchCause((cause) => Effect.logWarning("consent record not written", { cause: Cause.pretty(cause) })),
  )

/** Newest first. */
export function list(input: { directory?: string; limit?: number } = {}): Row[] {
  return Database.use((db) =>
    db
      .select()
      .from(PermissionLedgerTable)
      .where(input.directory === undefined ? undefined : eq(PermissionLedgerTable.directory, input.directory))
      .orderBy(desc(PermissionLedgerTable.time), desc(PermissionLedgerTable.id))
      .limit(Math.min(Math.max(input.limit ?? 50, 1), 500))
      .all(),
  )
}

export * as PermissionLedger from "./ledger"
