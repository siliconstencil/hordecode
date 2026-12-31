import { describe, expect, test } from "bun:test"
import { Database as BunSqlite } from "bun:sqlite"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import * as fs from "fs/promises"
import os from "os"
import path from "path"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { memoryLockDeps } from "./test-deps"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"

type Row = {
  path: string
  body: string
  bodyIdx: string
}

function makeConfigLayer() {
  const stub = {
    get: () => Effect.succeed({ memory: {}, checkpoint: {} } as never),
    getGlobal: () => Effect.succeed({} as never),
    getConsoleState: () => Effect.succeed({} as never),
    update: () => Effect.succeed(undefined),
    updateGlobal: () => Effect.succeed({} as never),
    invalidate: () => Effect.succeed(undefined),
    directories: () => Effect.succeed([] as string[]),
    waitForDependencies: () => Effect.succeed(undefined),
  } as unknown as Config.Interface
  return Layer.succeed(Config.Service, stub)
}

function initMemory(database: Database.Interface) {
  return Effect.gen(function* () {
    yield* MemoryService
  }).pipe(
    Effect.provide(
      (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
        Layer.provide(Layer.succeed(Database.Service, database)),
        Layer.provide(makeConfigLayer()),
        Layer.provide(memoryLockDeps),
      ),
    ),
    Effect.scoped,
  )
}

function withDatabase<A>(file: string, fn: (database: Database.Interface) => Effect.Effect<A>) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const database = yield* Database.Service
      return yield* fn(database)
    }).pipe(Effect.provide(Database.layerFromPath(file)), Effect.scoped) as Effect.Effect<A>,
  )
}

function insertRows(database: Database.Interface, rows: Row[]) {
  return Effect.forEach(rows, (row) =>
    database.db
      .run(
        sql`INSERT INTO memory_fts (path, scope, scope_id, type, body, body_idx, fingerprint, last_indexed_at)
          VALUES (${row.path}, 'global', '', 'concept', ${row.body}, ${row.bodyIdx}, ${row.path}, 1)`,
      )
      .pipe(Effect.orDie),
  )
}

function initSnapshot(database: Database.Interface) {
  return Effect.gen(function* () {
    const beforeChanges =
      (yield* database.db.get<{ n: number }>(sql`SELECT total_changes() AS n`).pipe(Effect.orDie))?.n ?? 0
    const beforeSchema =
      (yield* database.db.get<{ schema_version: number }>(sql`PRAGMA schema_version`).pipe(Effect.orDie))
        ?.schema_version ?? 0
    yield* initMemory(database)
    const afterChanges =
      (yield* database.db.get<{ n: number }>(sql`SELECT total_changes() AS n`).pipe(Effect.orDie))?.n ?? 0
    const afterSchema =
      (yield* database.db.get<{ schema_version: number }>(sql`PRAGMA schema_version`).pipe(Effect.orDie))
        ?.schema_version ?? 0
    return {
      changes: Number(afterChanges) - Number(beforeChanges),
      schema: Number(afterSchema) - Number(beforeSchema),
    }
  })
}

function matchPaths(database: Database.Interface, term: string) {
  return database.db
    .all<{ path: string }>(
      sql`SELECT memory_fts.path FROM memory_fts_idx JOIN memory_fts ON memory_fts.id = memory_fts_idx.rowid
        WHERE memory_fts_idx MATCH ${term} ORDER BY memory_fts.path`,
    )
    .pipe(Effect.orDie)
}

function stateVersion(database: Database.Interface) {
  return database.db
    .all<{ version: number }>(sql`SELECT version FROM memory_fts_state WHERE id = 1`)
    .pipe(Effect.catch(() => Effect.succeed([] as Array<{ version: number }>)))
}

function coldBuildChanges(rows: Row[]) {
  const db = new BunSqlite(":memory:")
  db.run(
    "CREATE TABLE memory_fts (id integer primary key autoincrement, body_idx text not null default '')",
  )
  for (const row of rows) {
    db.run("INSERT INTO memory_fts (body_idx) VALUES (?)", [row.bodyIdx])
  }
  const before = (db.query("SELECT total_changes() AS n").get() as { n: number }).n
  db.run(
    `CREATE VIRTUAL TABLE memory_fts_idx USING fts5(
      body_idx,
      content='memory_fts',
      content_rowid='id',
      tokenize='unicode61 remove_diacritics 1'
    )`,
  )
  db.run("INSERT INTO memory_fts_idx(memory_fts_idx) VALUES('rebuild')")
  const after = (db.query("SELECT total_changes() AS n").get() as { n: number }).n
  db.close()
  return after - before
}

const rows: Row[] = [
  { path: "/synthetic/alpha", body: "alpha beta", bodyIdx: "alpha beta" },
  { path: "/synthetic/gamma", body: "gamma delta", bodyIdx: "gamma delta" },
]

async function setupCurrent(file: string, seed: Row[]) {
  return withDatabase(file, (database) =>
    Effect.gen(function* () {
      yield* insertRows(database, seed)
      const snapshot = yield* initSnapshot(database)
      return snapshot
    }),
  )
}

describe("memory FTS initialization", () => {
  test("startup with an intact index does not rebuild", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-intact-"))
    const file = path.join(dir, "db.sqlite")
    await setupCurrent(file, rows)

    const snapshot = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        const result = yield* initSnapshot(database)
        const state = yield* stateVersion(database)
        const hits = yield* matchPaths(database, "alpha")
        return { result, state, hits }
      }),
    )

    expect(snapshot.result.changes).toBe(0)
    expect(snapshot.result.schema).toBe(0)
    expect(snapshot.state).toEqual([{ version: 2 }])
    expect(snapshot.hits).toEqual([{ path: "/synthetic/alpha" }])
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("backfill latch survives restart and resets when a row body_idx is blanked", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-latch-"))
    const file = path.join(dir, "db.sqlite")
    const seed: Row[] = [
      ...rows,
      { path: "/synthetic/space", body: " \t\n ", bodyIdx: "" },
    ]
    await setupCurrent(file, seed)

    const readLatch = (database: Database.Interface) =>
      database.db
        .all<{ version: number; backfill_done: number }>(
          sql`SELECT version, backfill_done FROM memory_fts_state WHERE id = 1`,
        )
        .pipe(Effect.catch(() => Effect.succeed([] as Array<{ version: number; backfill_done: number }>)))

    const restart = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        const result = yield* initSnapshot(database)
        const latch = yield* readLatch(database)
        return { result, latch }
      }),
    )
    expect(restart.result.changes).toBe(0)
    expect(restart.latch).toEqual([{ version: 2, backfill_done: 1 }])

    const raw = new BunSqlite(file)
    raw.run("UPDATE memory_fts SET body_idx = '' WHERE path = '/synthetic/alpha'")
    raw.close()

    const reset = await withDatabase(file, (database) => readLatch(database))
    expect(reset).toEqual([{ version: 2, backfill_done: 0 }])

    const rebuilt = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        const result = yield* initSnapshot(database)
        const latch = yield* readLatch(database)
        const row = yield* database.db
          .get<{ body_idx: string }>(sql`SELECT body_idx FROM memory_fts WHERE path = '/synthetic/alpha'`)
          .pipe(Effect.orDie)
        return { result, latch, row }
      }),
    )
    expect(rebuilt.result.changes).toBeGreaterThan(0)
    expect(rebuilt.latch).toEqual([{ version: 2, backfill_done: 1 }])
    expect(rebuilt.row?.body_idx).toBe("alpha beta")
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("first build with seeded rows rebuilds exactly once", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-first-"))
    const file = path.join(dir, "db.sqlite")

    const snapshot = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        yield* insertRows(database, rows)
        const result = yield* initSnapshot(database)
        const state = yield* stateVersion(database)
        const hits = yield* matchPaths(database, "alpha")
        return { result, state, hits }
      }),
    )

    expect(snapshot.result.changes).toBe(coldBuildChanges(rows) + 2)
    expect(snapshot.result.schema).toBeGreaterThan(0)
    expect(snapshot.state).toEqual([{ version: 2 }])
    expect(snapshot.hits).toEqual([{ path: "/synthetic/alpha" }])
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("version change rebuilds a same-count drifted index exactly once", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-version-"))
    const file = path.join(dir, "db.sqlite")
    await setupCurrent(file, rows)
    const raw = new BunSqlite(file)
    raw.run(
      "INSERT INTO memory_fts_idx(memory_fts_idx, rowid, body_idx) VALUES('delete', 1, 'alpha beta')",
    )
    raw.run("INSERT INTO memory_fts_idx(rowid, body_idx) VALUES(1, 'bogusword')")
    raw.run("UPDATE memory_fts_state SET version = 0 WHERE id = 1")
    raw.close()

    const snapshot = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        const result = yield* initSnapshot(database)
        const state = yield* stateVersion(database)
        const alpha = yield* matchPaths(database, "alpha")
        const bogus = yield* matchPaths(database, "bogusword")
        return { result, state, alpha, bogus }
      }),
    )

    expect(snapshot.result.changes).toBe(coldBuildChanges(rows) + 2)
    expect(snapshot.state).toEqual([{ version: 2 }])
    expect(snapshot.alpha).toEqual([{ path: "/synthetic/alpha" }])
    expect(snapshot.bogus).toEqual([])
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("legacy index schema rebuilds exactly once", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-schema-"))
    const file = path.join(dir, "db.sqlite")
    await setupCurrent(file, rows)
    const raw = new BunSqlite(file)
    raw.run("DROP TABLE memory_fts_idx")
    raw.run(
      `CREATE VIRTUAL TABLE memory_fts_idx USING fts5(
        body,
        content='memory_fts',
        content_rowid='id',
        tokenize='unicode61 remove_diacritics 1'
      )`,
    )
    raw.run("INSERT INTO memory_fts_idx(memory_fts_idx) VALUES('rebuild')")
    raw.close()

    const snapshot = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        const result = yield* initSnapshot(database)
        const state = yield* stateVersion(database)
        const index =
          (
            yield* database.db
              .get<{ sql: string }>(
                sql`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_fts_idx'`,
              )
              .pipe(Effect.orDie)
          )?.sql ?? ""
        const hits = yield* matchPaths(database, "alpha")
        return { result, state, index, hits }
      }),
    )

    expect(snapshot.result.changes).toBe(coldBuildChanges(rows) + 2)
    expect(snapshot.state).toEqual([{ version: 2 }])
    expect(snapshot.index).toContain("body_idx")
    expect(snapshot.hits).toEqual([{ path: "/synthetic/alpha" }])
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("count-mismatched index rebuilds exactly once", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-count-"))
    const file = path.join(dir, "db.sqlite")
    await setupCurrent(file, rows)
    const raw = new BunSqlite(file)
    raw.run("DROP TRIGGER memory_fts_ad")
    raw.run("DELETE FROM memory_fts WHERE id = 2")
    raw.run(
      `CREATE TRIGGER memory_fts_ad AFTER DELETE ON memory_fts BEGIN
        INSERT INTO memory_fts_idx(memory_fts_idx, rowid, body_idx) VALUES('delete', old.id, old.body_idx);
      END`,
    )
    raw.close()

    const snapshot = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        const result = yield* initSnapshot(database)
        const state = yield* stateVersion(database)
        const counts = yield* database.db
          .get<{ rows: number; idx: number }>(
            sql`SELECT (SELECT count(*) FROM memory_fts) AS rows, (SELECT count(*) FROM memory_fts_idx_docsize) AS idx`,
          )
          .pipe(Effect.orDie)
        const alpha = yield* matchPaths(database, "alpha")
        const gamma = yield* matchPaths(database, "gamma")
        return { result, state, counts, alpha, gamma }
      }),
    )

    expect(snapshot.result.changes).toBe(coldBuildChanges([rows[0]]) + 2)
    expect(snapshot.state).toEqual([{ version: 2 }])
    expect(snapshot.counts).toEqual({ rows: 1, idx: 1 })
    expect(snapshot.alpha).toEqual([{ path: "/synthetic/alpha" }])
    expect(snapshot.gamma).toEqual([])
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("empty-body rows do not cause a second rebuild during first build", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-empty-"))
    const file = path.join(dir, "db.sqlite")
    const seed: Row[] = [
      rows[0],
      { path: "/synthetic/empty", body: "", bodyIdx: "" },
      { path: "/synthetic/space", body: " \t\n ", bodyIdx: "" },
    ]

    const snapshot = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        yield* insertRows(database, seed)
        const result = yield* initSnapshot(database)
        const state = yield* stateVersion(database)
        const empty = yield* database.db
          .all<{ body_idx: string }>(
            sql`SELECT body_idx FROM memory_fts WHERE path IN ('/synthetic/empty', '/synthetic/space') ORDER BY path`,
          )
          .pipe(Effect.orDie)
        const counts = yield* database.db
          .get<{ rows: number; idx: number }>(
            sql`SELECT (SELECT count(*) FROM memory_fts) AS rows, (SELECT count(*) FROM memory_fts_idx_docsize) AS idx`,
          )
          .pipe(Effect.orDie)
        const hits = yield* matchPaths(database, "alpha")
        return { result, state, empty, counts, hits }
      }),
    )

    expect(snapshot.result.changes).toBe(coldBuildChanges(seed) + 2)
    expect(snapshot.state).toEqual([{ version: 2 }])
    expect(snapshot.empty).toEqual([{ body_idx: "" }, { body_idx: "" }])
    expect(snapshot.counts).toEqual({ rows: 3, idx: 3 })
    expect(snapshot.hits).toEqual([{ path: "/synthetic/alpha" }])
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("restart with empty-body rows does not rebuild", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fts-init-empty-restart-"))
    const file = path.join(dir, "db.sqlite")
    const seed: Row[] = [
      rows[0],
      { path: "/synthetic/empty", body: "", bodyIdx: "" },
      { path: "/synthetic/space", body: " \t\n ", bodyIdx: "" },
    ]
    await setupCurrent(file, seed)

    const snapshot = await withDatabase(file, (database) =>
      Effect.gen(function* () {
        const result = yield* initSnapshot(database)
        const state = yield* stateVersion(database)
        const hits = yield* matchPaths(database, "alpha")
        return { result, state, hits }
      }),
    )

    expect(snapshot.result.changes).toBe(0)
    expect(snapshot.result.schema).toBe(0)
    expect(snapshot.state).toEqual([{ version: 2 }])
    expect(snapshot.hits).toEqual([{ path: "/synthetic/alpha" }])
    await fs.rm(dir, { recursive: true, force: true })
  })
})
