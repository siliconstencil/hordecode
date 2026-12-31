import { Effect } from "effect"
import { ulid } from "ulid"
import { Database } from "@opencode-ai/core/storage"
import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { InboxTable, type InboxRow } from "./inbox.sql"
import { InboxReceiverNotFound } from "./inbox-errors"

export interface EnqueueInput {
  receiverSessionID: SessionID
  receiverSupervisorID: string
  senderSessionID?: SessionID
  senderSupervisorID?: string
  content: string
  type?: string
}

// Shared by inbox.send and the supervisor stuck scan: the only path that may
// create a queued inbox row. A missing receiver is rejected before the insert,
// so a notice can never be addressed to a session/actor that no longer exists.
// The stuck scan must not bypass send validation;
// MiMo v0.1.11 packages/opencode/src/inbox/inbox.ts:143-155 reg.get check.
export function enqueueInboxRow<R>(
  lookupReceiver: (receiverSessionID: SessionID, receiverSupervisorID: string) => Effect.Effect<R | undefined>,
  input: EnqueueInput,
): Effect.Effect<{ inboxID: string; type: string; receiver: R }, InboxReceiverNotFound> {
  return Effect.gen(function* () {
    const receiverSupervisorID = input.receiverSupervisorID
    if (!receiverSupervisorID) {
      return yield* Effect.fail(
        new InboxReceiverNotFound({ receiverSessionID: input.receiverSessionID, receiverSupervisorID: "" }),
      )
    }
    const receiver = yield* lookupReceiver(input.receiverSessionID, receiverSupervisorID)
    if (!receiver) {
      return yield* Effect.fail(new InboxReceiverNotFound({ receiverSessionID: input.receiverSessionID, receiverSupervisorID }))
    }
    const row = {
      id: ulid(),
      receiver_session_id: input.receiverSessionID,
      receiver_supervisor_id: receiverSupervisorID,
      sender_session_id: input.senderSessionID ?? null,
      sender_supervisor_id: input.senderSupervisorID ?? null,
      type: input.type ?? "text",
      content: { text: input.content },
      state: "queued" as const,
      created_at: Date.now(),
    }
    // Synchronous legacy insert: wait for the writer gate so an open Effect-client
    // transaction is not blocked behind the JS thread. MiMo v0.1.11 inbox/inbox.ts:165
    // inserts directly: one sync connection (storage/db.bun.ts:5), no gate.
    yield* waitWriterIdle("inbox.enqueue")
    yield* Effect.sync(() => Database.use((db) => db.insert(InboxTable).values(row as InboxRow).run()))
    return { inboxID: row.id, type: row.type, receiver }
  })
}
