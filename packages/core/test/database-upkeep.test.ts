import { describe, expect, test } from "bun:test"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import path from "path"
import { DatabaseUpkeep } from "@opencode-ai/core/database/upkeep"
import { DatabaseHealth } from "@opencode-ai/core/database/health"
import { tmpdir } from "./fixture/tmpdir"

const makeDb = EffectDrizzleSqlite.makeWithDefaults()
type Db = Effect.Success<typeof makeDb>

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS event_sequence (aggregate_id text PRIMARY KEY, seq integer NOT NULL, owner_id text)",
  "CREATE TABLE IF NOT EXISTS event (id text PRIMARY KEY, aggregate_id text NOT NULL, seq integer NOT NULL, type text NOT NULL, data text NOT NULL)",
  "CREATE UNIQUE INDEX IF NOT EXISTS event_aggregate_seq_idx ON event (aggregate_id, seq)",
  "CREATE TABLE IF NOT EXISTS session (id text PRIMARY KEY, workspace_id text, time_updated integer NOT NULL)",
  "CREATE TABLE IF NOT EXISTS session_run_state (session_id text NOT NULL, agent_id text NOT NULL, status text NOT NULL, PRIMARY KEY (session_id, agent_id))",
  "CREATE TABLE IF NOT EXISTS db_upkeep (id integer PRIMARY KEY, owner text NOT NULL, expires_at integer NOT NULL, heartbeat_at integer, last_run_at integer, last_status text, last_duration_ms integer, last_rows_removed integer, last_error text, vacuum_at integer, vacuum_duration_ms integer, busy_count integer DEFAULT 0 NOT NULL)",
]

const withDb = <A>(filename: string, body: (db: Db) => Effect.Effect<A, unknown, any>) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* makeDb
      yield* db.run(sql`PRAGMA journal_mode = WAL`)
      yield* db.run(sql`PRAGMA busy_timeout = 5000`)
      for (const statement of SCHEMA) yield* db.run(sql.raw(statement))
      return yield* body(db)
    }).pipe(Effect.provide(SqliteClient.layer({ filename })), Effect.scoped) as Effect.Effect<A, unknown, never>,
  )

const IDLE = 10 * 60 * 1000

type Row = { aggregate: string; seq: number; type: string; entity: string }

const seed = (db: Db, rows: Row[]) =>
  Effect.forEach(rows, (row) => {
    const data =
      row.type.startsWith("message.part.updated")
        ? { sessionID: row.aggregate, part: { id: row.entity } }
        : row.type.startsWith("message.updated") || row.type.startsWith("session.updated")
          ? { sessionID: row.aggregate, info: { id: row.entity } }
          : row.type.startsWith("session.next.tool.progress")
            ? { sessionID: row.aggregate, assistantMessageID: "msg_x", callID: row.entity }
            : { sessionID: row.aggregate }
    return db.run(
      sql`INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (${`evt_${row.aggregate}_${row.seq}`}, ${row.aggregate}, ${row.seq}, ${row.type}, ${JSON.stringify(data)})`,
    )
  })

function supersededFixture(): Row[] {
  const part = (seq: number) => ({ aggregate: "s1", seq, type: "message.part.updated.1", entity: "prt_1" })
  const message = (seq: number) => ({ aggregate: "s1", seq, type: "message.updated.1", entity: "msg_1" })
  const session = (seq: number) => ({ aggregate: "s1", seq, type: "session.updated.1", entity: "s1" })
  return [
    part(0),
    part(1),
    part(2),
    message(3),
    message(4),
    session(5),
    session(6),
    { aggregate: "s1", seq: 7, type: "session.created.1", entity: "s1" },
    { aggregate: "s1", seq: 8, type: "message.removed.1", entity: "msg_2" },
  ]
}

describe("DatabaseUpkeep.runCycle", () => {
  test("keeps the newest snapshot per entity and never tombstones, created events or boundaries", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "a.db"), (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        const rows = supersededFixture()
        yield* seed(db, rows)
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        const before = yield* db.all<{ type: string }>(sql`SELECT type FROM event`)
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename: path.join(dir.path, "a.db"),
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 2, cycleBudgetMs: 10_000 },
        })
        const after = yield* db.all<{ type: string; seq: number }>(sql`SELECT type, seq FROM event ORDER BY seq`)
        const sequence = yield* db.get<{ seq: number }>(sql`SELECT seq FROM event_sequence WHERE aggregate_id = 's1'`)
        return { cycle, before: before.length, after, sequence: sequence?.seq }
      }),
    )
    expect(result.cycle.status).toBe("ok")
    expect(result.cycle.rowsRemoved).toBe(4)
    expect(result.cycle.batches).toBe(2)
    expect(result.before).toBe(9)
    expect(result.after.map((row) => row.seq)).toEqual([2, 4, 6, 7, 8])
    expect(result.after.map((row) => row.type)).toEqual([
      "message.part.updated.1",
      "message.updated.1",
      "session.updated.1",
      "session.created.1",
      "message.removed.1",
    ])
    expect(result.sequence).toBe(8)
    expect(result.cycle.seqMismatch).toBe(0)
  })

  test("respects owner, workspace, running turn and idle gates", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "b.db"), (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('owned', NULL, ${old}), ('workspace', 'ws', ${old}), ('running', NULL, ${old}), ('recent', NULL, ${now})`,
        )
        yield* db.run(sql`INSERT INTO session_run_state (session_id, agent_id, status) VALUES ('running', 'main', 'running')`)
        const rows: Row[] = []
        for (const aggregate of ["owned", "workspace", "running", "recent"]) {
          rows.push({ aggregate, seq: 0, type: "message.part.updated.1", entity: "prt_1" })
          rows.push({ aggregate, seq: 1, type: "message.part.updated.1", entity: "prt_1" })
          rows.push({ aggregate, seq: 2, type: "message.updated.1", entity: "msg_1" })
          rows.push({ aggregate, seq: 3, type: "message.updated.1", entity: "msg_1" })
        }
        yield* seed(db, rows)
        yield* db.run(
          sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('owned', 3, 'peer'), ('workspace', 3, NULL), ('running', 3, NULL), ('recent', 3, NULL)`,
        )
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename: path.join(dir.path, "b.db"),
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
        })
        const counts = yield* db.all<{ aggregate_id: string; n: number }>(
          sql`SELECT aggregate_id, COUNT(*) AS n FROM event GROUP BY aggregate_id ORDER BY aggregate_id`,
        )
        return { cycle, counts }
      }),
    )
    expect(result.cycle.rowsRemoved).toBe(0)
    expect(result.counts).toEqual([
      { aggregate_id: "owned", n: 4 },
      { aggregate_id: "recent", n: 4 },
      { aggregate_id: "running", n: 4 },
      { aggregate_id: "workspace", n: 4 },
    ])
  })

  test("reports projected reads unchanged (message and part rows are never touched)", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "c.db"), (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(sql`CREATE TABLE message (id text PRIMARY KEY)`)
        yield* db.run(sql`CREATE TABLE part (id text PRIMARY KEY)`)
        yield* db.run(sql`INSERT INTO message (id) VALUES ('msg_1')`)
        yield* db.run(sql`INSERT INTO part (id) VALUES ('prt_1'), ('prt_2')`)
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        yield* seed(db, supersededFixture())
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        yield* DatabaseUpkeep.runCycle(db, {
          filename: path.join(dir.path, "c.db"),
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
        })
        const messages = yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM message`)
        const parts = yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM part`)
        return { messages: messages?.n, parts: parts?.n }
      }),
    )
    expect(result).toEqual({ messages: 1, parts: 2 })
  })

  test("two connections: one lease holder runs, an expired lease is taken over", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "d.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        yield* seed(db, supersededFixture())
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        const options = { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 }
        const held = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options,
          owner: "holder",
          now: now,
        })
        const skipped = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options,
          owner: "contender",
          now: now,
        })
        return { held, skipped }
      }),
    )
    // The first cycle releases its lease, so a cleaned-up holder leaves it free.
    expect(result.held.status).toBe("ok")
    expect(result.skipped.status).toBe("ok")

    const blocked = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(
          sql`INSERT OR REPLACE INTO db_upkeep (id, owner, expires_at, heartbeat_at) VALUES (1, 'other', ${now + 60_000}, ${now})`,
        )
        const skipped = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
          owner: "me",
          now,
        })
        yield* db.run(sql`UPDATE db_upkeep SET expires_at = ${now - 1} WHERE id = 1`)
        yield* db.run(sql`INSERT INTO event (id, aggregate_id, seq, type, data) VALUES ('evt_s1_9', 's1', 9, 'message.updated.1', '{"sessionID":"s1","info":{"id":"msg_1"}}')`)
        yield* db.run(sql`UPDATE event_sequence SET seq = 9 WHERE aggregate_id = 's1'`)
        const taken = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
          owner: "me",
          now,
        })
        const lease = yield* db.get<{ owner: string; expires_at: number }>(sql`SELECT owner, expires_at FROM db_upkeep WHERE id = 1`)
        return { skipped, taken, lease }
      }),
    )
    expect(blocked.skipped.status).toBe("skipped")
    expect(blocked.skipped.reason).toBe("lease held by another process")
    expect(blocked.taken.status).toBe("ok")
    expect(blocked.taken.rowsRemoved).toBe(1)
    expect(blocked.lease?.owner).toBe("me")
  })

  test("skips below the size threshold", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "e.db"), (db) =>
      DatabaseUpkeep.runCycle(db, {
        filename: path.join(dir.path, "e.db"),
        options: { minSizeBytes: 1024 * 1024 * 1024, idleMs: IDLE },
      }),
    )
    expect(result.status).toBe("skipped")
    expect(result.reason).toBe("below size threshold")
  })

  test("dedupes tool progress by call id and leaves v2 boundary events alone", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "h.db"), (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        const tool = (seq: number, text: string) => ({
          aggregate: "s1",
          seq,
          type: "session.next.tool.progress.1",
          entity: "msg_x:call_1",
          data: { sessionID: "s1", assistantMessageID: "msg_x", callID: "call_1", content: [{ type: "text", text }] },
        })
        const rows = [
          tool(0, "a"),
          tool(1, "b"),
          { aggregate: "s1", seq: 2, type: "session.next.text.ended.1", entity: "x" },
        ]
        for (const row of rows)
          yield* db.run(
            sql`INSERT INTO event (id, aggregate_id, seq, type, data) VALUES (${`evt_${row.seq}`}, ${row.aggregate}, ${row.seq}, ${row.type}, ${JSON.stringify((row as { data?: unknown }).data ?? { sessionID: "s1" })})`,
          )
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 2, NULL)`)
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename: path.join(dir.path, "h.db"),
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
        })
        const left = yield* db.all<{ type: string; seq: number }>(sql`SELECT type, seq FROM event ORDER BY seq`)
        return { cycle, left }
      }),
    )
    expect(result.cycle.rowsRemoved).toBe(1)
    expect(result.left).toEqual([
      { type: "session.next.tool.progress.1", seq: 1 },
      { type: "session.next.text.ended.1", seq: 2 },
    ])
  })

  test("optimizeHistoryFts runs on the runtime SQLite", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "i.db"), (db) =>
      Effect.gen(function* () {
        yield* db.run(sql.raw(`CREATE VIRTUAL TABLE history_fts_idx USING fts5(body)`))
        yield* DatabaseUpkeep.optimizeHistoryFts(db)
        return yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM history_fts_idx`)
      }),
    )
    expect(result?.n).toBe(0)
  })
})

describe("DatabaseUpkeep.vacuum", () => {
  test("refuses while a turn is running, runs otherwise and reports duration", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "f.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)`)
        yield* db.run(sql`INSERT INTO blob (body) VALUES (${"x".repeat(100_000)})`)
        yield* db.run(sql`DELETE FROM blob`)
        yield* db.run(sql`INSERT INTO session_run_state (session_id, agent_id, status) VALUES ('s1', 'main', 'running')`)
        const busy = yield* DatabaseUpkeep.vacuum(db, { filename })
        yield* db.run(sql`DELETE FROM session_run_state`)
        const ran = yield* DatabaseUpkeep.vacuum(db, { filename })
        return { busy, ran }
      }),
    )
    expect(result.busy.ran).toBe(false)
    expect(result.busy.reason).toContain("running turn")
    expect(result.ran.ran).toBe(true)
    expect(result.ran.durationMs).toBeGreaterThanOrEqual(0)
    expect(result.ran.afterFreePages).toBeLessThanOrEqual(result.ran.beforeFreePages)
  })
})

describe("DatabaseUpkeep.status", () => {
  test("is read-only and reports rows, the superseded estimate and the last run", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "g.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        yield* seed(db, supersededFixture())
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        const before = yield* DatabaseUpkeep.status(db, filename, IDLE)
        yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
        })
        const after = yield* DatabaseUpkeep.status(db, filename, IDLE)
        return { before, after }
      }),
    )
    expect(result.before.eventRows).toBe(9)
    expect(result.before.estimatedSupersededRows).toBe(4)
    expect(result.before.last).toBeNull()
    expect(result.before.lease).toBeNull()
    expect(result.after.eventRows).toBe(5)
    expect(result.after.estimatedSupersededRows).toBe(0)
    expect(result.after.last?.status).toBe("ok")
    expect(result.after.last?.rowsRemoved).toBe(4)
    expect(typeof result.after.vacuumRecommended).toBe("boolean")
    expect(typeof result.after.busyErrors).toBe("number")
  })
})

describe("DatabaseUpkeep.fromConfig", () => {
  test("defaults, overrides and the disabled flag", () => {
    expect(DatabaseUpkeep.fromConfig(undefined)).toEqual({ enabled: true, options: DatabaseUpkeep.DEFAULTS })
    expect(DatabaseUpkeep.fromConfig({ upkeep: false }).enabled).toBe(false)
    expect(
      DatabaseUpkeep.fromConfig({ batch_size: 100, idle_minutes: 3, cycle_budget_ms: 500, min_size_mb: 2, vacuum: "auto" })
        .options,
    ).toEqual({ batchSize: 100, idleMs: 180_000, cycleBudgetMs: 500, minSizeBytes: 2 * 1024 * 1024, vacuum: "auto" })
  })
})

describe("DatabaseHealth", () => {
  test("counts busy observations", () => {
    DatabaseHealth.resetBusyForTest()
    DatabaseHealth.recordBusy()
    DatabaseHealth.recordBusy()
    expect(DatabaseHealth.busyErrors()).toBe(2)
    DatabaseHealth.resetBusyForTest()
  })
})

