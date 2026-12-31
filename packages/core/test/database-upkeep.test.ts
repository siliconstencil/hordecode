import { describe, expect, test } from "bun:test"
import { Database as Sqlite } from "bun:sqlite"
import { SqliteClient } from "@effect/sql-sqlite-bun"
import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import path from "path"
import { existsSync, mkdirSync } from "node:fs"
import { DatabaseUpkeep } from "@opencode-ai/core/database/upkeep"
import { DatabaseHealth } from "@opencode-ai/core/database/health"
import { tmpdir } from "./fixture/tmpdir"

const makeDb = EffectDrizzleSqlite.makeWithDefaults()
type Db = Effect.Success<typeof makeDb>

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS event_sequence (aggregate_id text PRIMARY KEY, seq integer NOT NULL, owner_id text)",
  "CREATE TABLE IF NOT EXISTS event (id text PRIMARY KEY, aggregate_id text NOT NULL, seq integer NOT NULL, type text NOT NULL, data text NOT NULL)",
  "CREATE UNIQUE INDEX IF NOT EXISTS event_aggregate_seq_idx ON event (aggregate_id, seq)",
  "CREATE INDEX IF NOT EXISTS event_aggregate_type_seq_idx ON event (aggregate_id, type, seq)",
  "CREATE TABLE IF NOT EXISTS session (id text PRIMARY KEY, workspace_id text, time_updated integer NOT NULL)",
  "CREATE INDEX IF NOT EXISTS session_time_updated_id_idx ON session (time_updated, id)",
  "CREATE TABLE IF NOT EXISTS session_run_state (session_id text NOT NULL, agent_id text NOT NULL, status text NOT NULL, PRIMARY KEY (session_id, agent_id))",
  "CREATE TABLE IF NOT EXISTS db_upkeep (id integer PRIMARY KEY, owner text NOT NULL, expires_at integer NOT NULL, heartbeat_at integer, last_run_at integer, last_status text, last_duration_ms integer, last_rows_removed integer, last_error text, vacuum_at integer, vacuum_duration_ms integer, busy_count integer DEFAULT 0 NOT NULL, cursor_time integer, cursor_id text, last_estimated_rows integer, last_rows_remaining integer, last_full_pass_at integer)",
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

type Row = {
  aggregate: string
  seq: number
  type: string
  entity: string
  time?: number
  created?: number
  updated?: number
  completed?: number
}

const seed = (db: Db, rows: Row[]) =>
  Effect.forEach(rows, (row) => {
    const infoTime = {
      ...(row.created === undefined ? {} : { created: row.created }),
      ...(row.updated === undefined ? {} : { updated: row.updated }),
      ...(row.completed === undefined ? {} : { completed: row.completed }),
    }
    const data =
      row.type.startsWith("message.part.updated")
        ? { sessionID: row.aggregate, part: { id: row.entity }, ...(row.time === undefined ? {} : { time: row.time }) }
        : row.type.startsWith("message.updated") || row.type.startsWith("session.updated")
          ? {
              sessionID: row.aggregate,
              info: {
                id: row.entity,
                ...(row.created === undefined && row.updated === undefined && row.completed === undefined
                  ? {}
                  : { time: infoTime }),
              },
            }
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

  test("resumes after the stored cursor and persists it when the cycle completes", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "cursor.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old}), ('s2', NULL, ${old + 1000}), ('s3', NULL, ${old + 2000})`,
        )
        const rows: Row[] = []
        for (const aggregate of ["s1", "s2", "s3"]) {
          rows.push({ aggregate, seq: 0, type: "message.part.updated.1", entity: "prt_1" })
          rows.push({ aggregate, seq: 1, type: "message.part.updated.1", entity: "prt_1" })
          rows.push({ aggregate, seq: 2, type: "message.updated.1", entity: "msg_1" })
          rows.push({ aggregate, seq: 3, type: "message.updated.1", entity: "msg_1" })
        }
        yield* seed(db, rows)
        yield* db.run(
          sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 3, NULL), ('s2', 3, NULL), ('s3', 3, NULL)`,
        )
        yield* db.run(
          sql`INSERT INTO db_upkeep (id, owner, expires_at, cursor_time, cursor_id, last_full_pass_at) VALUES (1, 'previous', 0, ${old}, 's1', ${now})`,
        )
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
          owner: "me",
        })
        const counts = yield* db.all<{ aggregate_id: string; n: number }>(
          sql`SELECT aggregate_id, COUNT(*) AS n FROM event GROUP BY aggregate_id ORDER BY aggregate_id`,
        )
        const cursor = yield* db.get<{ cursor_time: number | null; cursor_id: string | null }>(
          sql`SELECT cursor_time, cursor_id FROM db_upkeep WHERE id = 1`,
        )
        return { cycle, counts, cursor, expected: old + 2000 }
      }),
    )
    expect(result.cycle.rowsRemoved).toBe(4)
    expect(result.counts).toEqual([
      { aggregate_id: "s1", n: 4 },
      { aggregate_id: "s2", n: 2 },
      { aggregate_id: "s3", n: 2 },
    ])
    expect(result.cursor).toEqual({ cursor_time: result.expected, cursor_id: "s3" })
  })

  test("keeps the cursor when the budget stops before any group", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "budget.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old}), ('s2', NULL, ${old + 1000})`,
        )
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s1", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s2", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s2", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
        ])
        yield* db.run(
          sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 1, NULL), ('s2', 1, NULL)`,
        )
        yield* db.run(
          sql`INSERT INTO db_upkeep (id, owner, expires_at, cursor_time, cursor_id, last_full_pass_at) VALUES (1, 'previous', 0, ${old}, 's1', ${now})`,
        )
        const stopped = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 0 },
          owner: "me",
        })
        const cursor = yield* db.get<{ cursor_time: number | null; cursor_id: string | null }>(
          sql`SELECT cursor_time, cursor_id FROM db_upkeep WHERE id = 1`,
        )
        const resumed = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
          owner: "me",
        })
        return { old, stopped, cursor, resumed }
      }),
    )
    expect(result.stopped.status).toBe("partial")
    expect(result.stopped.rowsRemoved).toBe(0)
    expect(result.cursor).toEqual({ cursor_time: result.old, cursor_id: "s1" })
    expect(result.resumed.status).toBe("ok")
    expect(result.resumed.rowsRemoved).toBe(1)
  })

  test("reports sequence mismatches only for aggregates it touched", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "touched.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old}), ('s2', NULL, ${old + 1000})`,
        )
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s1", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s2", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s2", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
        ])
        yield* db.run(
          sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 0, NULL), ('s2', 1, NULL)`,
        )
        yield* db.run(
          sql`INSERT INTO db_upkeep (id, owner, expires_at, cursor_time, cursor_id, last_full_pass_at) VALUES (1, 'previous', 0, ${old}, 's1', ${now})`,
        )
        const options = { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 }
        const scoped = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        yield* db.run(sql`UPDATE session SET time_updated = ${old + 2000} WHERE id = 's1'`)
        const full = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        return { scoped, full }
      }),
    )
    expect(result.scoped.rowsRemoved).toBe(1)
    expect(result.scoped.seqMismatch).toBe(0)
    expect(result.full.rowsRemoved).toBe(1)
    expect(result.full.seqMismatch).toBe(1)
  })

  test("chunks one aggregate newest-first through the aggregate seq index", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "plan.db"), (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${Date.now() - IDLE - 1000})`)
        yield* seed(db, supersededFixture())
        const plan = yield* db.all<{ detail: string }>(
          sql`EXPLAIN QUERY PLAN ${DatabaseUpkeep.candidateChunk("s1", Number.MAX_SAFE_INTEGER)}`,
        )
        return plan.map((row) => row.detail).join("\n")
      }),
    )
    expect(result).toContain("event_aggregate_seq_idx")
  })


  test("picks idle sessions in cursor order through the session time index", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "page-plan.db"), (db) =>
      Effect.gen(function* () {
        const plan = yield* db.all<{ detail: string }>(
          sql`EXPLAIN QUERY PLAN ${DatabaseUpkeep.idleSessionsSelect(Date.now(), { time: 0, id: "" }, 50)}`,
        )
        return plan.map((row) => row.detail).join("\n")
      }),
    )
    expect(result).toContain("session_time_updated_id_idx")
  })

  test("keeps the newest snapshot of every entity, not one per kind", async () => {
    await using dir = await tmpdir()
    const result = await withDb(path.join(dir.path, "entities.db"), (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "prt_a" },
          { aggregate: "s1", seq: 1, type: "message.part.updated.1", entity: "prt_a" },
          { aggregate: "s1", seq: 2, type: "message.part.updated.1", entity: "prt_b" },
          { aggregate: "s1", seq: 3, type: "message.part.updated.1", entity: "prt_b" },
          { aggregate: "s1", seq: 4, type: "message.updated.1", entity: "msg_x" },
          { aggregate: "s1", seq: 5, type: "message.updated.1", entity: "msg_x" },
          { aggregate: "s1", seq: 6, type: "message.updated.1", entity: "msg_y" },
          { aggregate: "s1", seq: 7, type: "message.updated.1", entity: "msg_y" },
        ])
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 7, NULL)`)
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename: path.join(dir.path, "entities.db"),
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
        })
        const left = yield* db.all<{ seq: number }>(sql`SELECT seq FROM event ORDER BY seq`)
        return { cycle, left: left.map((row) => row.seq) }
      }),
    )
    expect(result.cycle.rowsRemoved).toBe(4)
    expect(result.left).toEqual([1, 3, 5, 7])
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
    // The first cycle releases its lease and records the high-water mark.
    expect(result.held.status).toBe("ok")
    expect(result.skipped.status).toBe("skipped")
    expect(result.skipped.reason).toBe("no work")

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
        yield* db.run(sql`UPDATE session SET time_updated = ${now - 20 * 60 * 1000 + 1000} WHERE id = 's1'`)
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

  test("first idle cycle records its baseline, then idle cycles write nothing", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "baseline.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const options = { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000, reclaim: false }
        const first = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        const row = yield* db.get<{
          last_run_at: number | null
          last_status: string | null
          cursor_time: number | null
          cursor_id: string | null
        }>(sql`SELECT last_run_at, last_status, cursor_time, cursor_id FROM db_upkeep WHERE id = 1`)
        const changesBefore = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        const second = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        const changesAfter = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        return { first, row, second, delta: changesAfter - changesBefore }
      }),
    )
    expect(result.first.status).toBe("ok")
    expect(result.row?.last_status).toBe("ok")
    expect(result.row?.last_run_at).toBeNumber()
    expect(result.row?.cursor_time).toBe(0)
    expect(result.second.status).toBe("skipped")
    expect(result.second.reason).toBe("no work")
    expect(result.delta).toBe(0)
  })

  test("idle cycle after a completed pass writes nothing", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "idle.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old})`)
        yield* seed(db, supersededFixture())
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        const options = { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000, reclaim: false }
        const first = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        const row = yield* db.get(sql`SELECT * FROM db_upkeep WHERE id = 1`)
        const changesBefore = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        const second = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        const changesAfter = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        const after = yield* db.get(sql`SELECT * FROM db_upkeep WHERE id = 1`)
        return { first, second, row, after, delta: changesAfter - changesBefore }
      }),
    )
    expect(result.first.status).toBe("ok")
    expect(result.first.rowsRemoved).toBe(4)
    expect(result.second.status).toBe("skipped")
    expect(result.second.reason).toBe("no work")
    expect(result.delta).toBe(0)
    expect(result.after).toEqual(result.row)
  })

  test("processes only sessions past the stored high-water mark", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "highwater.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old}), ('s2', NULL, ${old + 1000})`,
        )
        const rows: Row[] = []
        for (const aggregate of ["s1", "s2"]) {
          rows.push({ aggregate, seq: 0, type: "message.part.updated.1", entity: "prt_1" })
          rows.push({ aggregate, seq: 1, type: "message.part.updated.1", entity: "prt_1" })
        }
        yield* seed(db, rows)
        yield* db.run(
          sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 1, NULL), ('s2', 1, NULL)`,
        )
        const options = { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000, reclaim: false }
        const first = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        const cursor = yield* db.get<{ cursor_time: number | null; cursor_id: string | null }>(
          sql`SELECT cursor_time, cursor_id FROM db_upkeep WHERE id = 1`,
        )
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s3', NULL, ${old + 2000})`)
        yield* db.run(sql`UPDATE session SET time_updated = ${old + 3000} WHERE id = 's2'`)
        yield* seed(db, [
          { aggregate: "s2", seq: 2, type: "message.part.updated.1", entity: "prt_2" },
          { aggregate: "s2", seq: 3, type: "message.part.updated.1", entity: "prt_2" },
          { aggregate: "s3", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s3", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
        ])
        yield* db.run(sql`UPDATE event_sequence SET seq = 3 WHERE aggregate_id = 's2'`)
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s3', 1, NULL)`)
        const second = yield* DatabaseUpkeep.runCycle(db, { filename, options, owner: "me" })
        const counts = yield* db.all<{ aggregate_id: string; n: number }>(
          sql`SELECT aggregate_id, COUNT(*) AS n FROM event GROUP BY aggregate_id ORDER BY aggregate_id`,
        )
        return { first, second, cursor, counts, expected: old + 1000 }
      }),
    )
    expect(result.first.rowsRemoved).toBe(2)
    expect(result.cursor).toEqual({ cursor_time: result.expected, cursor_id: "s2" })
    expect(result.second.status).toBe("ok")
    expect(result.second.rowsRemoved).toBe(2)
    expect(result.counts).toEqual([
      { aggregate_id: "s1", n: 1 },
      { aggregate_id: "s2", n: 2 },
      { aggregate_id: "s3", n: 1 },
    ])
  })

  test("a stale full pass does not run on an otherwise idle database", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "fullpass-idle.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old})`)
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s1", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
        ])
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 1, NULL)`)
        const fullPassAt = now - 25 * 60 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO db_upkeep (id, owner, expires_at, cursor_time, cursor_id, last_run_at, last_full_pass_at) VALUES (1, 'previous', 0, ${old + 10_000}, 'z', ${now - 1000}, ${fullPassAt})`,
        )
        const changesBefore = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000, reclaim: false },
          owner: "me",
        })
        const changesAfter = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        const row = yield* db.get<{ last_full_pass_at: number | null }>(
          sql`SELECT last_full_pass_at FROM db_upkeep WHERE id = 1`,
        )
        const count = yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM event`)
        return { cycle, delta: changesAfter - changesBefore, row, count: count?.n, fullPassAt }
      }),
    )
    expect(result.cycle.status).toBe("skipped")
    expect(result.cycle.reason).toBe("no work")
    expect(result.delta).toBe(0)
    expect(result.row?.last_full_pass_at).toBe(result.fullPassAt)
    expect(result.count).toBe(2)
  })

  test("full pass due ignores the cursor once when there is work", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "fullpass-due.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old}), ('s3', NULL, ${old + 20_000})`,
        )
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s1", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s3", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s3", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
        ])
        yield* db.run(
          sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 1, NULL), ('s3', 1, NULL)`,
        )
        const fullPassAt = now - 25 * 60 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO db_upkeep (id, owner, expires_at, cursor_time, cursor_id, last_run_at, last_full_pass_at) VALUES (1, 'previous', 0, ${old + 10_000}, 'z', ${now - 1000}, ${fullPassAt})`,
        )
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000, reclaim: false },
          owner: "me",
          now,
        })
        const counts = yield* db.all<{ aggregate_id: string; n: number }>(
          sql`SELECT aggregate_id, COUNT(*) AS n FROM event GROUP BY aggregate_id ORDER BY aggregate_id`,
        )
        const row = yield* db.get<{
          cursor_time: number | null
          cursor_id: string | null
          last_full_pass_at: number | null
        }>(sql`SELECT cursor_time, cursor_id, last_full_pass_at FROM db_upkeep WHERE id = 1`)
        return { cycle, counts, row, now }
      }),
    )
    expect(result.cycle.status).toBe("ok")
    expect(result.cycle.rowsRemoved).toBe(2)
    expect(result.counts).toEqual([
      { aggregate_id: "s1", n: 1 },
      { aggregate_id: "s3", n: 1 },
    ])
    expect(result.row?.last_full_pass_at).toBe(result.now)
    expect(result.row?.cursor_id).toBe("s3")
  })

  test("full pass within 24h keeps the cursor", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "fullpass-recent.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old}), ('s3', NULL, ${old + 20_000})`,
        )
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s1", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s3", seq: 0, type: "message.part.updated.1", entity: "prt_1" },
          { aggregate: "s3", seq: 1, type: "message.part.updated.1", entity: "prt_1" },
        ])
        yield* db.run(
          sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 1, NULL), ('s3', 1, NULL)`,
        )
        const fullPassAt = now - 60 * 60 * 1000
        yield* db.run(
          sql`INSERT INTO db_upkeep (id, owner, expires_at, cursor_time, cursor_id, last_run_at, last_full_pass_at) VALUES (1, 'previous', 0, ${old + 10_000}, 'z', ${now - 1000}, ${fullPassAt})`,
        )
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000, reclaim: false },
          owner: "me",
          now,
        })
        const counts = yield* db.all<{ aggregate_id: string; n: number }>(
          sql`SELECT aggregate_id, COUNT(*) AS n FROM event GROUP BY aggregate_id ORDER BY aggregate_id`,
        )
        const row = yield* db.get<{ last_full_pass_at: number | null }>(
          sql`SELECT last_full_pass_at FROM db_upkeep WHERE id = 1`,
        )
        return { cycle, counts, row, fullPassAt }
      }),
    )
    expect(result.cycle.status).toBe("ok")
    expect(result.cycle.rowsRemoved).toBe(1)
    expect(result.counts).toEqual([
      { aggregate_id: "s1", n: 2 },
      { aggregate_id: "s3", n: 1 },
    ])
    expect(result.row?.last_full_pass_at).toBe(result.fullPassAt)
  })

  test("a refused lease writes nothing", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "refused.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        const old = now - 20 * 60 * 1000
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${old})`)
        yield* seed(db, supersededFixture())
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        yield* db.run(
          sql`INSERT INTO db_upkeep (id, owner, expires_at, heartbeat_at, last_run_at, last_status) VALUES (1, 'holder', ${now + 60_000}, ${now}, ${old}, 'ok')`,
        )
        const row = yield* db.get(sql`SELECT * FROM db_upkeep WHERE id = 1`)
        const changesBefore = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
          owner: "contender",
          now,
        })
        const changesAfter = (yield* db.get<{ n: number }>(sql`SELECT total_changes() AS n`))?.n ?? 0
        const after = yield* db.get(sql`SELECT * FROM db_upkeep WHERE id = 1`)
        return { cycle, row, after, delta: changesAfter - changesBefore }
      }),
    )
    expect(result.cycle.status).toBe("skipped")
    expect(result.cycle.reason).toBe("lease held by another process")
    expect(result.delta).toBe(0)
    expect(result.after).toEqual(result.row)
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
    expect(result.ran.walBeforeBytes).toBeGreaterThanOrEqual(0)
    expect(result.ran.walAfterBytes).toBeLessThanOrEqual(result.ran.walBeforeBytes)
  })

  test("reports a wal that stays untruncated while another connection reads", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "g.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)`)
        yield* db.run(sql`INSERT INTO blob (body) VALUES (${"x".repeat(100_000)})`)
        yield* db.run(sql`DELETE FROM blob`)
        const reader = new Sqlite(filename)
        reader.run("PRAGMA busy_timeout = 0")
        reader.run("BEGIN")
        reader.query("SELECT count(*) FROM blob").get()
        yield* db.run(sql`PRAGMA busy_timeout = 0`)
        const ran = yield* DatabaseUpkeep.vacuum(db, { filename, truncateBudgetMs: 0 })
        reader.run("COMMIT")
        reader.close()
        return ran
      }),
    )
    expect(result.ran).toBe(true)
    expect(result.checkpoint?.truncated).toBe(false)
    expect(result.checkpoint?.busy).toBe(1)
    expect(result.walAfterBytes).toBeGreaterThan(0)
  })

  test("truncates the wal when no other connection reads", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "h.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)`)
        yield* db.run(sql`INSERT INTO blob (body) VALUES (${"x".repeat(100_000)})`)
        yield* db.run(sql`DELETE FROM blob`)
        return yield* DatabaseUpkeep.vacuum(db, { filename })
      }),
    )
    expect(result.ran).toBe(true)
    expect(result.checkpoint?.truncated).toBe(true)
    expect(result.checkpoint?.busy).toBe(0)
    expect(result.walAfterBytes).toBe(0)
  })
})

describe("DatabaseUpkeep.status", () => {
  test("is read-only, shows the cached estimate and counts fresh only on request", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "g.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        const now = Date.now()
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        yield* seed(db, supersededFixture())
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        const before = yield* DatabaseUpkeep.status(db, filename, IDLE, now)
        const beforeFresh = yield* DatabaseUpkeep.status(db, filename, IDLE, now, true)
        yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { minSizeBytes: 0, idleMs: IDLE, batchSize: 100, cycleBudgetMs: 10_000 },
        })
        const after = yield* DatabaseUpkeep.status(db, filename, IDLE, now)
        const afterFresh = yield* DatabaseUpkeep.status(db, filename, IDLE, now, true)
        return { before, beforeFresh, after, afterFresh }
      }),
    )
    expect(result.before.eventRows).toBe(9)
    expect(result.before.archiveBytes).toBe(0)
    expect(result.before.archiveFile).toBe(path.join(dir.path, "g-archive.db"))
    expect(result.before.estimatedSupersededRows).toBeNull()
    expect(result.before.last).toBeNull()
    expect(result.before.lease).toBeNull()
    expect(result.beforeFresh.freshEstimate).toBe(4)
    expect(result.after.eventRows).toBe(5)
    expect(result.after.estimatedSupersededRows).toBe(0)
    expect(result.after.freshEstimate).toBeUndefined()
    expect(result.after.estimate).toEqual({ rowsRemoved: 4, remaining: 0, at: expect.any(Number) })
    expect(result.after.last?.status).toBe("ok")
    expect(result.after.last?.rowsRemoved).toBe(4)
    expect(result.after.last?.estimatedRows).toBe(4)
    expect(result.after.last?.remainingRows).toBe(0)
    expect(result.afterFresh.freshEstimate).toBe(0)
    expect(typeof result.after.vacuumRecommended).toBe("boolean")
    expect(typeof result.after.busyErrors).toBe("number")
  })

  test("reports the sibling archive file and its size", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "h.db")
    const archiveFile = path.join(dir.path, "h-archive.db")
    const raw = new Sqlite(archiveFile, { create: true })
    raw.run(
      "CREATE TABLE event_archive (id TEXT PRIMARY KEY, aggregate_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, archived_at INTEGER NOT NULL)",
    )
    raw.run(
      "INSERT INTO event_archive (id, aggregate_id, seq, type, data, archived_at) VALUES ('e0', 's0', 0, 't', '{}', 1)",
    )
    raw.close()
    const result = await withDb(filename, (db) => DatabaseUpkeep.status(db, filename, IDLE, Date.now()))
    expect(result.archiveFile).toBe(archiveFile)
    expect(result.archiveBytes).toBeGreaterThan(0)
  })
})

describe("DatabaseUpkeep.fromConfig", () => {
  test("db.vacuum manual and auto produce the same reclaim policy", () => {
    const manual = DatabaseUpkeep.fromConfig({ vacuum: "manual" }).options
    const auto = DatabaseUpkeep.fromConfig({ vacuum: "auto" }).options
    expect({ ...auto, vacuum: "manual" }).toEqual(manual)
    expect(auto.reclaim).toBe(true)
  })

  test("defaults, overrides and the disabled flag", () => {
    expect(DatabaseUpkeep.fromConfig(undefined)).toEqual({ enabled: true, options: DatabaseUpkeep.DEFAULTS })
    expect(DatabaseUpkeep.fromConfig({ upkeep: false }).enabled).toBe(false)
    expect(DatabaseUpkeep.fromConfig(undefined).options.eventRetentionDays).toBe(30)
    expect(DatabaseUpkeep.fromConfig({ event_retention_days: 0 }).options.eventRetentionDays).toBe(0)
    expect(DatabaseUpkeep.fromConfig({ event_retention_days: 7 }).options.eventRetentionDays).toBe(7)
    expect(DatabaseUpkeep.fromConfig({ event_retention_days: -1 }).options.eventRetentionDays).toBe(30)
    expect(DatabaseUpkeep.fromConfig(undefined).options.archiveRetentionDays).toBe(0)
    expect(DatabaseUpkeep.fromConfig({ archive_retention_days: 0 }).options.archiveRetentionDays).toBe(0)
    expect(DatabaseUpkeep.fromConfig({ archive_retention_days: 14 }).options.archiveRetentionDays).toBe(14)
    expect(DatabaseUpkeep.fromConfig({ archive_retention_days: -1 }).options.archiveRetentionDays).toBe(0)
    expect(
      DatabaseUpkeep.fromConfig({ batch_size: 100, idle_minutes: 3, cycle_budget_ms: 500, min_size_mb: 2, vacuum: "auto" })
        .options,
    ).toEqual({
      ...DatabaseUpkeep.DEFAULTS,
      batchSize: 100,
      idleMs: 180_000,
      cycleBudgetMs: 500,
      minSizeBytes: 2 * 1024 * 1024,
      vacuum: "auto",
    })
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


describe("DatabaseUpkeep.reclaim (incremental)", () => {
  const precreate = (file: string, incremental: boolean) => {
    const raw = new Sqlite(file, { create: true })
    if (incremental) raw.run("PRAGMA auto_vacuum = INCREMENTAL")
    raw.run("PRAGMA journal_mode = WAL")
    raw.run("CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)")
    raw.close()
  }
  const SMALL = { reclaimMinPages: 10, reclaimBatchPages: 20, reclaimBusyMs: 100 }
  const churn = (db: Db) =>
    Effect.gen(function* () {
      // One transaction, not 400 autocommits. Each autocommit is a WAL fsync; under disk
      // contention 400 of them overran bun's 5 s default timeout (fork-only test helper, no upstream copy).
      yield* db.run(sql`BEGIN`)
      for (let i = 0; i < 400; i++) yield* db.run(sql`INSERT INTO blob (body) VALUES (${"x".repeat(2000) + i})`)
      yield* db.run(sql`COMMIT`)
      yield* db.run(sql`DELETE FROM blob`)
    })
  const free = (db: Db) =>
    db.get<{ freelist_count: number }>(sql`PRAGMA freelist_count`).pipe(Effect.map((row) => row?.freelist_count ?? 0))

  test("reclaims in bounded batches down to the floor and shrinks the file", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "r1.db")
    precreate(filename, true)
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* churn(db)
        const before = yield* free(db)
        // The single-transaction churn leaves the data in the WAL; fold it into the main file first.
        yield* db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`)
        const size = DatabaseUpkeep.bytes(filename).main
        const out = yield* DatabaseUpkeep.reclaim(db, { filename, options: SMALL })
        yield* db.run(sql`PRAGMA wal_checkpoint(TRUNCATE)`)
        return { before, after: yield* free(db), out, shrunk: size - DatabaseUpkeep.bytes(filename).main }
      }),
    )
    expect(result.before).toBeGreaterThan(100)
    expect(result.out.status).toBe("reclaimed")
    expect(result.out.reason).toBe("floor reached")
    expect(result.out.batches).toBeGreaterThan(3)
    expect(result.out.pagesFreed).toBe(result.before - result.after)
    expect(result.out.bytesFreed).toBe(result.out.pagesFreed * 4096)
    expect(result.after).toBeLessThan(10)
    expect(result.after).toBeGreaterThanOrEqual(0)
    expect(result.shrunk).toBeGreaterThan(result.out.bytesFreed / 2)
  })

  test("never runs while a turn is running, directly or through a cycle", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "r2.db")
    precreate(filename, true)
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* churn(db)
        yield* db.run(sql`INSERT INTO session_run_state (session_id, agent_id, status) VALUES ('s1', 'main', 'running')`)
        const before = yield* free(db)
        const direct = yield* DatabaseUpkeep.reclaim(db, { filename, options: SMALL })
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { ...SMALL, minSizeBytes: 0, idleMs: IDLE },
        })
        const afterBusy = yield* free(db)
        yield* db.run(sql`DELETE FROM session_run_state`)
        const later = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { ...SMALL, minSizeBytes: 0, idleMs: IDLE },
        })
        return { before, direct, cycle, afterBusy, later, afterLater: yield* free(db) }
      }),
    )
    expect(result.direct.status).toBe("stopped")
    expect(result.direct.reason).toBe("turn running")
    expect(result.direct.batches).toBe(0)
    expect(result.cycle.reclaim?.batches ?? 0).toBe(0)
    expect(result.afterBusy).toBe(result.before)
    expect(result.later.reclaim?.status).toBe("reclaimed")
    expect(result.later.reclaim?.batches).toBeGreaterThan(0)
    expect(result.afterLater).toBeLessThan(10)
  })

  test("is a no-op on a NONE database and below the floor", async () => {
    await using dir = await tmpdir()
    const none = path.join(dir.path, "r3.db")
    precreate(none, false)
    const below = path.join(dir.path, "r4.db")
    precreate(below, true)
    const result = await withDb(none, (db) =>
      Effect.gen(function* () {
        yield* churn(db)
        const before = yield* free(db)
        const out = yield* DatabaseUpkeep.reclaim(db, { filename: none, options: SMALL })
        return { before, out, after: yield* free(db) }
      }),
    )
    expect(result.out.status).toBe("skipped")
    expect(result.out.reason).toContain("not INCREMENTAL")
    expect(result.after).toBe(result.before)
    const second = await withDb(below, (db) =>
      Effect.gen(function* () {
        yield* churn(db)
        return yield* DatabaseUpkeep.reclaim(db, { filename: below, options: { ...SMALL, reclaimMinPages: 1_000_000 } })
      }),
    )
    expect(second.status).toBe("skipped")
    expect(second.reason).toBe("below floor")
    expect(second.batches).toBe(0)
  })

  test('vacuum: "auto" never runs a full VACUUM and leaves a NONE database alone', async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "r6.db")
    precreate(filename, false)
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* churn(db)
        const before = yield* free(db)
        const cycle = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { ...SMALL, minSizeBytes: 0, idleMs: IDLE, vacuum: "auto" },
        })
        const mode = yield* db.get<{ auto_vacuum: number }>(sql`PRAGMA auto_vacuum`)
        return { before, cycle, after: yield* free(db), mode: mode?.auto_vacuum }
      }),
    )
    expect(result.before).toBeGreaterThan(100)
    expect(result.after).toBe(result.before)
    expect(result.mode).toBe(0)
    expect((result.cycle as { vacuum?: unknown }).vacuum).toBeUndefined()
    expect(result.cycle.reclaim?.status).toBe("skipped")
  })

  test("reclaim runs before dedupe within its budget share, and dedupe still runs", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "r7.db")
    precreate(filename, true)
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* churn(db)
        const now = Date.now()
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 20 * 60 * 1000})`)
        yield* seed(db, supersededFixture())
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 8, NULL)`)
        const budget = 600
        const started = Date.now()
        const share = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { ...SMALL, reclaimBatchPages: 5, minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: budget, reclaimShare: 0.25 },
        })
        const total = Date.now() - started
        const none = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          options: { ...SMALL, minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: budget, reclaimShare: 0 },
        })
        return { share, total, none }
      }),
    )
    // The reclaim slice is capped at 25 percent of the budget (150 ms plus one batch) and did work.
    expect(result.share.reclaim?.batches).toBeGreaterThan(0)
    expect(result.share.reclaim?.status).toBe("stopped")
    expect(result.share.reclaim?.reason).toBe("cycle budget reached")
    expect(result.share.reclaim?.durationMs).toBeLessThan(450)
    // Dedupe is not starved by a large freelist: it ran in the same cycle.
    expect(result.share.rowsRemoved).toBeGreaterThan(0)
    expect(result.share.status).toBe("ok")
    // A zero share gives reclaim no slice at all.
    expect(result.none.reclaim?.batches ?? 0).toBe(0)
  })

  test("aborts after the short busy wait when a writer holds the lock", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "r5.db")
    precreate(filename, true)
    const writer = new Sqlite(filename)
    try {
      const result = await withDb(filename, (db) =>
        Effect.gen(function* () {
          yield* churn(db)
          writer.run("PRAGMA busy_timeout = 0")
          writer.run("BEGIN IMMEDIATE")
          const start = performance.now()
          const out = yield* DatabaseUpkeep.reclaim(db, { filename, options: SMALL })
          const timeout = yield* db.get<{ timeout: number }>(sql`PRAGMA busy_timeout`)
          return { out, ms: performance.now() - start, timeout: timeout?.timeout }
        }),
      )
      expect(result.out.status).toBe("busy")
      expect(result.out.batches).toBe(0)
      expect(result.ms).toBeLessThan(2000)
      expect(result.timeout).toBe(5000)
    } finally {
      writer.run("ROLLBACK")
      writer.close()
    }
  })
})

describe("DatabaseUpkeep.vacuum conversion and status", () => {
  const mode = (db: Db) =>
    db.get<{ auto_vacuum: number }>(sql`PRAGMA auto_vacuum`).pipe(Effect.map((row) => row?.auto_vacuum ?? -1))

  test("vacuum converts a NONE database to INCREMENTAL and keeps INCREMENTAL", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "v1.db")
    const result = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)`)
        yield* db.run(sql`INSERT INTO blob (body) VALUES (${"x".repeat(100_000)})`)
        const before = yield* mode(db)
        const first = yield* DatabaseUpkeep.vacuum(db, { filename })
        const afterFirst = yield* mode(db)
        const second = yield* DatabaseUpkeep.vacuum(db, { filename })
        return { before, first, afterFirst, second, afterSecond: yield* mode(db) }
      }),
    )
    expect(result.before).toBe(0)
    expect(result.first.ran).toBe(true)
    expect(result.first.autoVacuumBefore).toBe(0)
    expect(result.first.autoVacuumAfter).toBe(2)
    expect(result.afterFirst).toBe(2)
    expect(result.second.autoVacuumBefore).toBe(2)
    expect(result.second.autoVacuumAfter).toBe(2)
    expect(result.afterSecond).toBe(2)
  })

  test("vacuum reports a clean busy refusal when another connection holds the write lock", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "v3.db")
    const other = new Sqlite(filename, { create: true })
    try {
      const result = await withDb(filename, (db) =>
        Effect.gen(function* () {
          yield* db.run(sql`CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)`)
          yield* db.run(sql`INSERT INTO blob (body) VALUES (${"x".repeat(50_000)})`)
          yield* db.run(sql`PRAGMA busy_timeout = 0`)
          other.run("PRAGMA busy_timeout = 0")
          other.run("BEGIN IMMEDIATE")
          return yield* DatabaseUpkeep.vacuum(db, { filename, truncateBudgetMs: 0 })
        }),
      )
      expect(result.ran).toBe(false)
      expect(result.busy).toBe(true)
      expect(result.reason).toBe("another Hordecode process is using the database; close it and retry")
    } finally {
      other.run("ROLLBACK")
      other.close()
    }
  })

  test("status reports the auto_vacuum mode name and the free percentage", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "v2.db")
    const out = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)`)
        yield* db.run(sql`INSERT INTO blob (body) VALUES (${"x".repeat(200_000)})`)
        yield* db.run(sql`DELETE FROM blob`)
        const none = yield* DatabaseUpkeep.status(db, filename, IDLE)
        yield* DatabaseUpkeep.vacuum(db, { filename })
        const converted = yield* DatabaseUpkeep.status(db, filename, IDLE)
        return { none, converted }
      }),
    )
    expect(out.none.autoVacuum).toBe(0)
    expect(out.none.autoVacuumMode).toBe("none")
    expect(out.none.freePercent).toBeGreaterThan(0)
    expect(out.none.freePercent).toBeCloseTo((out.none.freelistPages / out.none.pageCount) * 100, 6)
    expect(out.converted.autoVacuumMode).toBe("incremental")
    expect(out.converted.freelistPages).toBe(0)
  })
})

describe("DatabaseUpkeep retention and archive", () => {
  const DAY = 86_400_000

  test("archives and removes old closed-session events while keeping newer events", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "ret1.db")
    const archiveFile = path.join(dir.path, "ret1-archive.db")
    const now = Date.now()
    const oldTime = now - 40 * DAY
    const recentTime = now - 1 * DAY
    const out = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s_old', NULL, ${now - 40 * DAY})`)
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s_new', NULL, ${now - 1 * DAY})`)
        yield* seed(db, [
          { aggregate: "s_old", seq: 0, type: "message.part.updated.1", entity: "p0", time: oldTime },
          { aggregate: "s_old", seq: 1, type: "message.updated.1", entity: "m0", created: oldTime },
          { aggregate: "s_old", seq: 2, type: "message.part.updated.1", entity: "p1", time: recentTime },
          { aggregate: "s_new", seq: 0, type: "message.part.updated.1", entity: "p2", time: oldTime },
          { aggregate: "s_new", seq: 1, type: "message.part.updated.1", entity: "p3", time: recentTime },
        ])
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s_old', 2, NULL)`)
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s_new', 1, NULL)`)
        const result = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          now,
          options: { minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: 10_000, reclaim: false, batchSize: 5000 },
        })
        const live = yield* db.all<{ id: string; aggregate_id: string; seq: number }>(
          sql`SELECT id, aggregate_id, seq FROM event ORDER BY aggregate_id, seq`,
        )
        const sequences = yield* db.all<{ aggregate_id: string; seq: number }>(
          sql`SELECT aggregate_id, seq FROM event_sequence ORDER BY aggregate_id`,
        )
        return { result, live, sequences }
      }),
    )
    expect(out.result.status).toBe("ok")
    expect(out.result.retention?.rowsArchived).toBe(2)
    expect(out.result.retention?.rowsRemoved).toBe(2)
    expect(out.result.retention?.archiveFile).toBe(archiveFile)
    expect(out.result.retention?.archiveBytesBefore).toBe(0)
    expect(out.result.retention?.archiveBytesAfter).toBeGreaterThan(0)
    expect(out.result.rowsRemoved).toBe(0)
    expect(out.result.seqMismatch).toBe(0)
    expect(out.live).toEqual([
      { id: "evt_s_new_0", aggregate_id: "s_new", seq: 0 },
      { id: "evt_s_new_1", aggregate_id: "s_new", seq: 1 },
      { id: "evt_s_old_2", aggregate_id: "s_old", seq: 2 },
    ])
    expect(out.sequences).toEqual([
      { aggregate_id: "s_new", seq: 1 },
      { aggregate_id: "s_old", seq: 2 },
    ])
    const archive = new Sqlite(archiveFile, { readonly: true })
    try {
      const rows = archive
        .query("SELECT id, aggregate_id, seq, type, data, archived_at FROM event_archive ORDER BY id")
        .all() as Array<{ id: string; aggregate_id: string; seq: number; type: string; data: string; archived_at: number }>
      expect(rows.map((row) => row.id)).toEqual(["evt_s_old_0", "evt_s_old_1"])
      expect(rows.map((row) => row.aggregate_id)).toEqual(["s_old", "s_old"])
      expect(rows.map((row) => row.seq)).toEqual([0, 1])
      expect(rows.every((row) => row.archived_at === now)).toBe(true)
      expect(JSON.parse(rows[0].data)).toEqual({ sessionID: "s_old", part: { id: "p0" }, time: oldTime })
    } finally {
      archive.close()
    }
  })

  test("maintains sequence invariants and keeps rows without a payload timestamp", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "ret2.db")
    const now = Date.now()
    const oldTime = now - 40 * DAY
    const out = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s_all', NULL, ${now - 40 * DAY})`)
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s_part', NULL, ${now - 40 * DAY})`)
        yield* seed(db, [
          { aggregate: "s_all", seq: 0, type: "message.part.updated.1", entity: "a0", time: oldTime },
          { aggregate: "s_all", seq: 1, type: "message.part.updated.1", entity: "a1", time: oldTime },
          { aggregate: "s_part", seq: 0, type: "message.part.updated.1", entity: "p0", time: oldTime },
          { aggregate: "s_part", seq: 1, type: "message.part.updated.1", entity: "pu" },
        ])
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s_all', 1, NULL)`)
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s_part', 1, NULL)`)
        const result = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          now,
          options: { minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: 10_000, reclaim: false, batchSize: 5000 },
        })
        const live = yield* db.all<{ id: string }>(sql`SELECT id FROM event ORDER BY id`)
        const sequences = yield* db.all<{ aggregate_id: string; seq: number }>(
          sql`SELECT aggregate_id, seq FROM event_sequence ORDER BY aggregate_id`,
        )
        return { result, live, sequences }
      }),
    )
    expect(out.result.status).toBe("ok")
    expect(out.result.retention?.rowsArchived).toBe(3)
    expect(out.result.retention?.rowsRemoved).toBe(3)
    expect(out.result.seqMismatch).toBe(0)
    expect(out.live).toEqual([{ id: "evt_s_part_1" }])
    // G5: a fully archived session keeps its counter so a reopen continues after the archived seqs.
    expect(out.sequences).toEqual([
      { aggregate_id: "s_all", seq: 1 },
      { aggregate_id: "s_part", seq: 1 },
    ])
  })

  test("retention 0 keeps every event and creates no archive", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "ret3.db")
    const archiveFile = path.join(dir.path, "ret3-archive.db")
    const now = Date.now()
    const out = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 40 * DAY})`)
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "p0", time: now - 40 * DAY },
        ])
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 0, NULL)`)
        const result = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          now,
          options: { minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: 10_000, reclaim: false, eventRetentionDays: 0 },
        })
        const live = yield* db.all<{ id: string }>(sql`SELECT id FROM event`)
        const sequences = yield* db.all<{ aggregate_id: string; seq: number }>(sql`SELECT aggregate_id, seq FROM event_sequence`)
        return { result, live, sequences }
      }),
    )
    expect(out.result.status).toBe("ok")
    expect(out.result.retention).toBeUndefined()
    expect(out.result.rowsRemoved).toBe(0)
    expect(out.live).toEqual([{ id: "evt_s1_0" }])
    expect(out.sequences).toEqual([{ aggregate_id: "s1", seq: 0 }])
    expect(existsSync(archiveFile)).toBe(false)
  })

  test("bounds retention deletes by the configured batch size", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "ret4.db")
    const now = Date.now()
    const oldTime = now - 40 * DAY
    const out = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 40 * DAY})`)
        yield* seed(
          db,
          Array.from({ length: 5 }, (_, seq) => ({
            aggregate: "s1",
            seq,
            type: "message.part.updated.1",
            entity: `p${seq}`,
            time: oldTime,
          })),
        )
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 4, NULL)`)
        const result = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          now,
          options: { minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: 10_000, reclaim: false, batchSize: 2 },
        })
        const live = yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM event`)
        const sequences = yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM event_sequence`)
        return { result, live, sequences }
      }),
    )
    expect(out.result.status).toBe("ok")
    expect(out.result.retention?.rowsArchived).toBe(5)
    expect(out.result.retention?.rowsRemoved).toBe(5)
    expect(out.result.retention?.batches).toBe(3)
    expect(out.result.retention?.maxBatchMs).toBeLessThan(2000)
    expect(out.result.seqMismatch).toBe(0)
    expect(out.live?.n).toBe(0)
    expect(out.sequences?.n).toBe(1) // G5: counter kept after a full archive
  })

  test("archive retention prunes archived rows older than the window in bounded batches", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "arc1.db")
    const archiveFile = path.join(dir.path, "arc1-archive.db")
    const now = Date.now()
    const raw = new Sqlite(archiveFile, { create: true })
    raw.run(
      "CREATE TABLE event_archive (id TEXT PRIMARY KEY, aggregate_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, archived_at INTEGER NOT NULL)",
    )
    raw.run(
      "INSERT INTO event_archive (id, aggregate_id, seq, type, data, archived_at) VALUES ('old0', 's0', 0, 't', '{}', ?)",
      [now - 40 * DAY],
    )
    raw.run(
      "INSERT INTO event_archive (id, aggregate_id, seq, type, data, archived_at) VALUES ('old1', 's0', 1, 't', '{}', ?)",
      [now - 35 * DAY],
    )
    raw.run(
      "INSERT INTO event_archive (id, aggregate_id, seq, type, data, archived_at) VALUES ('new0', 's0', 2, 't', '{}', ?)",
      [now - 1 * DAY],
    )
    raw.close()
    const out = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`INSERT INTO event (id, aggregate_id, seq, type, data) VALUES ('evt_live', 's_live', 0, 'session.created.1', '{}')`)
        const result = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          now,
          options: {
            minSizeBytes: 0,
            idleMs: IDLE,
            cycleBudgetMs: 10_000,
            reclaim: false,
            eventRetentionDays: 0,
            archiveRetentionDays: 30,
            batchSize: 1,
          },
        })
        const live = yield* db.get<{ n: number }>(sql`SELECT COUNT(*) AS n FROM event`)
        return { result, live }
      }),
    )
    expect(out.result.status).toBe("ok")
    expect(out.result.archivePruned).toBe(2)
    expect(out.live?.n).toBe(1)
    const archive = new Sqlite(archiveFile, { readonly: true })
    try {
      const rows = archive.query("SELECT id FROM event_archive ORDER BY id").all() as Array<{ id: string }>
      expect(rows.map((row) => row.id)).toEqual(["new0"])
    } finally {
      archive.close()
    }
  })

  test("archive retention 0 keeps every archived row", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "arc2.db")
    const archiveFile = path.join(dir.path, "arc2-archive.db")
    const now = Date.now()
    const raw = new Sqlite(archiveFile, { create: true })
    raw.run(
      "CREATE TABLE event_archive (id TEXT PRIMARY KEY, aggregate_id TEXT NOT NULL, seq INTEGER NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, archived_at INTEGER NOT NULL)",
    )
    raw.run(
      "INSERT INTO event_archive (id, aggregate_id, seq, type, data, archived_at) VALUES ('old0', 's0', 0, 't', '{}', ?)",
      [now - 400 * DAY],
    )
    raw.close()
    const result = await withDb(filename, (db) =>
      DatabaseUpkeep.runCycle(db, {
        filename,
        now,
        options: { minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: 10_000, reclaim: false, eventRetentionDays: 0 },
      }),
    )
    expect(result.status).toBe("ok")
    expect(result.archivePruned ?? 0).toBe(0)
    const archive = new Sqlite(archiveFile, { readonly: true })
    try {
      const row = archive.query("SELECT COUNT(*) AS n FROM event_archive").get() as { n: number }
      expect(row.n).toBe(1)
    } finally {
      archive.close()
    }
  })

  test("deletes nothing when the archive cannot be opened", async () => {
    await using dir = await tmpdir()
    const filename = path.join(dir.path, "fail.db")
    mkdirSync(path.join(dir.path, "fail-archive.db"))
    const now = Date.now()
    const out = await withDb(filename, (db) =>
      Effect.gen(function* () {
        yield* db.run(sql`INSERT INTO session (id, workspace_id, time_updated) VALUES ('s1', NULL, ${now - 40 * DAY})`)
        yield* seed(db, [
          { aggregate: "s1", seq: 0, type: "message.part.updated.1", entity: "p0", time: now - 40 * DAY },
          { aggregate: "s1", seq: 1, type: "message.part.updated.1", entity: "pu" },
          { aggregate: "s1", seq: 2, type: "message.part.updated.1", entity: "pu" },
        ])
        yield* db.run(sql`INSERT INTO event_sequence (aggregate_id, seq, owner_id) VALUES ('s1', 2, NULL)`)
        const result = yield* DatabaseUpkeep.runCycle(db, {
          filename,
          now,
          options: { minSizeBytes: 0, idleMs: IDLE, cycleBudgetMs: 10_000, reclaim: false },
        })
        const live = yield* db.all<{ id: string }>(sql`SELECT id FROM event ORDER BY id`)
        const sequences = yield* db.all<{ aggregate_id: string; seq: number }>(sql`SELECT aggregate_id, seq FROM event_sequence`)
        return { result, live, sequences }
      }),
    )
    expect(out.result.status).toBe("error")
    expect(out.result.rowsRemoved).toBe(0)
    expect(out.result.retention).toBeUndefined()
    expect(out.live).toEqual([{ id: "evt_s1_0" }, { id: "evt_s1_1" }, { id: "evt_s1_2" }])
    expect(out.sequences).toEqual([{ aggregate_id: "s1", seq: 2 }])
  })
})
