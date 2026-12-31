import { waitIdle as waitWriterIdle } from "@opencode-ai/core/database/writer-gate"
import { and, eq, inArray, isNull } from "drizzle-orm"
import { Effect } from "effect"
import { ulid } from "ulid"
import { Database } from "@opencode-ai/core/storage"
import { PeerExchange } from "./exchange"
import { PeerIdentity } from "./identity"
import { PeerAskTable } from "./sql"
import type { PeerAskRow, PeerAskState } from "./sql"

// Hordecode-own (peer relay): an answering fork and a `session send` turn run in the sender's process. Their
// permission asks cross to the receiver's user through this table: the sender writes the ask and waits, an
// interactive process in the receiver's directory claims it, prompts and writes the answer.

// How long the sender waits for any receiver process to claim the ask before it counts as unattended.
export const CLAIM_MS = 6_000
const POLL = "300 millis"

export type Answer = "allowed" | "refused" | "unattended"

export function get(id: string): PeerAskRow | undefined {
  return Database.use((db) => db.select().from(PeerAskTable).where(eq(PeerAskTable.id, id)).get())
}

export function pending(exchangeIDs: string[]): PeerAskRow[] {
  if (exchangeIDs.length === 0) return []
  return Database.use((db) =>
    db
      .select()
      .from(PeerAskTable)
      .where(and(inArray(PeerAskTable.exchange_id, exchangeIDs), eq(PeerAskTable.state, "pending")))
      .all(),
  )
}

export function claim(id: string): Effect.Effect<void> {
  return waitWriterIdle("peer.relay.claim").pipe(
    Effect.andThen(
      Effect.sync(() =>
        Database.use((db) =>
          db
            .update(PeerAskTable)
            .set({ claimed_by: PeerIdentity.id })
            .where(and(eq(PeerAskTable.id, id), isNull(PeerAskTable.claimed_by)))
            .run(),
        ),
      ),
    ),
  )
}

// Only the first answer on a pending ask counts. The displayed text goes with it.
export function settle(id: string, state: Exclude<PeerAskState, "pending">): Effect.Effect<void> {
  return waitWriterIdle("peer.relay.settle").pipe(
    Effect.andThen(
      Effect.sync(() =>
        Database.use((db) =>
          db
            .update(PeerAskTable)
            .set({ state, patterns: "[]", metadata: "{}" })
            .where(and(eq(PeerAskTable.id, id), eq(PeerAskTable.state, "pending")))
            .run(),
        ),
      ),
    ),
  )
}

export const ask = Effect.fn("PeerRelay.ask")(function* (input: {
  sessionID: string
  permission: string
  patterns: readonly string[]
  metadata: Record<string, unknown>
  abort?: AbortSignal
}) {
  const exchange = PeerExchange.detachedFor(input.sessionID)
  if (!exchange || input.abort?.aborted) return "unattended" as Answer
  // The ask row is a sync legacy insert on every relayed permission ask: wait for an open Effect-client transaction.
  yield* waitWriterIdle("peer.ask")
  const id = ulid()
  const created = Date.now()
  Database.use((db) =>
    db
      .insert(PeerAskTable)
      .values({
        id,
        exchange_id: exchange.id,
        from_instance_id: PeerIdentity.id,
        permission: input.permission,
        patterns: JSON.stringify(input.patterns),
        metadata: JSON.stringify(input.metadata),
        state: "pending",
        claimed_by: null,
        created_at: created,
      })
      .run(),
  )
  const waited = Effect.gen(function* () {
    while (true) {
      const row = get(id)!
      if (row.state === "allowed") return "allowed" as Answer
      if (row.state === "refused") return "refused" as Answer
      if (row.state === "closed") return "unattended" as Answer
      const current = PeerExchange.get(exchange.id)
      const gone = !current || current.cancel_requested === 1 || input.abort?.aborted
      const unclaimed = row.claimed_by === null && Date.now() - created > CLAIM_MS
      if (gone || unclaimed || Date.now() - created > PeerExchange.APPROVAL_MS) {
        yield* settle(id, "closed")
        continue
      }
      yield* Effect.sleep(POLL)
    }
  })
  return yield* waited.pipe(Effect.onInterrupt(() => settle(id, "closed")))
})

export * as PeerRelay from "./relay"
