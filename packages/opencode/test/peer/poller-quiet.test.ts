import { beforeAll, describe, expect, test } from "bun:test"
import { migrateTestDatabase } from "../fixture/db"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { Notice } from "@opencode-ai/core/notice"
import { Session } from "../../src/session/session"
import { PeerInstanceTable, PeerMessageTable } from "../../src/peer/sql"
import { PeerMessage } from "../../src/peer/message"
import { PeerPoller } from "../../src/peer/poller"
import { PeerIdentity } from "../../src/peer/identity"
import { Config } from "../../src/config/config"

// Real SQLite, real PeerMessage and real poller: every write below goes through the poller's own connection,
// so PRAGMA data_version never moves. That is a quiet database.
function run(row: { receiver: string; state: "queued" | "delivering"; claimedAt?: number }, after: (db: any) => Effect.Effect<unknown, unknown>) {
  const delivered: string[] = []
  const session = {
    messages: () => Effect.succeed([{ info: { role: "user", agent: "build", model: { providerID: "p", modelID: "m" } } }]),
    updateMessage: (msg: unknown) => Effect.succeed(msg),
    updatePart: (part: { text: string }) => Effect.sync(() => (delivered.push(part.text), part)),
  }
  const config = Layer.succeed(Config.Service, {
    get: () => Effect.succeed({ peer: { enabled: true, accept: "same-directory" } }),
  } as never)
  const layer = PeerPoller.layer.pipe(
    Layer.provideMerge(PeerMessage.layer),
    Layer.provide(Layer.succeed(Session.Service, session as never)),
    Layer.provide(config),
    Layer.provide(Layer.succeed(Notice.Service, { note: () => Effect.void, recovered: () => Effect.void } as never)),
    Layer.provideMerge(Database.layerFromPath(":memory:")),
  )
  return Effect.runPromise(
    Effect.gen(function* () {
      const poller = yield* PeerPoller.Service
      const { db } = yield* Database.Service
      const at = Date.now()
      for (const id of [PeerIdentity.id, "B"])
        yield* db
          .insert(PeerInstanceTable)
          .values({ id, pid: process.pid, directory: "/work", protocol: "peer-db/1", version: "test", started_at: at, heartbeat_at: at, state: "active" })
          .run()
      yield* db.run(sql`INSERT INTO project (id,worktree,sandboxes,time_created,time_updated) VALUES ('p1','/work','[]',${at},${at})`)
      yield* db.run(
        sql`INSERT INTO session (id,project_id,slug,directory,title,version,time_created,time_updated) VALUES ('ses_b','p1','ses_b','/work','t','test',${at},${at})`,
      )
      yield* db
        .insert(PeerMessageTable)
        .values({
          id: "01A",
          message_id: "a",
          receiver_session_id: "ses_b" as never,
          receiver_instance_id: row.receiver,
          receiver_directory: "/work",
          sender_instance_id: "A",
          sender_directory: "/work",
          body: "PING",
          state: row.state,
          claim_id: row.claimedAt ? "claim_old" : null,
          claimed_at: row.claimedAt ?? null,
          expires_at: at + 3_600_000,
          hop: 0,
          created_at: at,
        })
        .run()
      yield* poller.probe()
      const before = delivered.length
      yield* after(db)
      for (let i = 0; i < PeerPoller.SWEEP_EVERY; i++) yield* poller.probe()
      const rows = yield* db.select().from(PeerMessageTable).all()
      return { before, delivered, states: rows.map((r) => r.state), drains: (yield* poller.stats()).drains }
    }).pipe(Effect.provide(layer), Effect.orDie),
  )
}


// PeerExchange writes go to the storage world's shared test file; migrate it (see fixture/db.ts).
beforeAll(() => migrateTestDatabase())

describe("peer poller on a quiet database", () => {
  test("delivers a row the sweep re-addressed after its receiver died, without a restart", async () => {
    // B stops heartbeating (kill -9); nothing else writes.
    const result = await run({ receiver: "B", state: "queued" }, (db) =>
      db
        .update(PeerInstanceTable)
        .set({ heartbeat_at: Date.now() - 120_000 })
        .where(sql`id = 'B'`)
        .run(),
    )
    expect(result.before).toBe(0)
    expect(result.delivered.length).toBe(1)
    expect(result.states).toEqual(["delivered"])
  })

  test("delivers a claim the sweep requeued", async () => {
    // Claimed just now, so the first probe leaves it; the claim then goes stale.
    const result = await run({ receiver: PeerIdentity.id, state: "delivering", claimedAt: Date.now() }, (db) =>
      db.update(PeerMessageTable).set({ claimed_at: Date.now() - 3_600_000 }).run(),
    )
    expect(result.before).toBe(0)
    expect(result.delivered.length).toBe(1)
    expect(result.states).toEqual(["delivered"])
  })

  test("a sweep that changed nothing does not force a drain", async () => {
    const result = await run({ receiver: "B", state: "queued" }, () => Effect.void)
    expect(result.delivered.length).toBe(0)
    expect(result.drains).toBe(1)
  })
})
