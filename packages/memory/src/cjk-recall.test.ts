// @ts-nocheck
import { describe, expect, test } from "bun:test"
import { Database as BunSqlite } from "bun:sqlite"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import * as fs from "fs/promises"
import path from "path"
import { buildSearchIndexText } from "@opencode-ai/core/util/search-text"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"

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

async function withMemory<A>(fn: (memory: MemoryService.Interface, db: unknown) => Effect.Effect<A>) {
  const dbLayer = Database.layerFromPath(":memory:")
  const configLayer = makeConfigLayer()
  const memProvided = (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
    Layer.provide(dbLayer),
    Layer.provide(configLayer),
  )
  const combined = Layer.merge(memProvided, dbLayer)
  const program = Effect.gen(function* () {
    const memory = yield* MemoryService
    const database = yield* Database.Service
    return yield* fn(memory, database.db)
  }).pipe(Effect.provide(combined), Effect.scoped) as Effect.Effect<A>
  return Effect.runPromise(program)
}

describe("memory CJK recall", () => {
  test("finds a mixed Han body through the segmented index", async () => {
    const hits = await withMemory((memory, db) =>
      Effect.gen(function* () {
        yield* memory.add({ scope: "global", type: "concept", body: "npm打包脚本2" })
        const row = yield* (db as { get: (q: unknown) => Effect.Effect<{ body_idx: string }> }).get(
          sql`SELECT body_idx FROM memory_fts WHERE body = 'npm打包脚本2'`,
        )
        expect(row.body_idx).toBe("npm 打 包 脚 本 2")
        return yield* memory.search({ query: "打包" })
      }),
    )
    expect(hits.length).toBeGreaterThanOrEqual(1)
  })

  test("search text helper is stable for plain text", () => {
    expect(buildSearchIndexText("plain text")).toBe("plain text")
  })

  test("init backfill is idempotent", async () => {
    const root = process.env.TMPDIR ?? "/home/hank/Desktop/developer/build-worktrees/suite-tmp"
    const dir = await fs.mkdtemp(path.join(root, "mem-cjk-"))
    const file = path.join(dir, "db.sqlite")
    const boot = async (seed: boolean) => {
      const dbLayer = Database.layerFromPath(file)
      const combined = Layer.merge(
        (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
          Layer.provide(dbLayer),
          Layer.provide(makeConfigLayer()),
        ),
        dbLayer,
      )
      return Effect.runPromise(
        Effect.gen(function* () {
          const memory = yield* MemoryService
          const database = yield* Database.Service
          if (seed) {
            yield* memory.add({ scope: "global", type: "concept", body: "npm打包脚本2" })
            yield* database.db.run(sql`UPDATE memory_fts SET body_idx = ''`).pipe(Effect.orDie)
          }
          return yield* database.db
            .get<{ rows: number; idx: number; body_idx: string }>(
              sql`SELECT (SELECT count(*) FROM memory_fts) AS rows, (SELECT count(*) FROM memory_fts_idx) AS idx, (SELECT body_idx FROM memory_fts LIMIT 1) AS body_idx`,
            )
            .pipe(Effect.orDie)
        }).pipe(Effect.provide(combined), Effect.scoped) as Effect.Effect<{
          rows: number
          idx: number
          body_idx: string
        }>,
      )
    }
    const first = await boot(true)
    const second = await boot(false)
    expect(second.rows).toBe(first.rows)
    expect(second.idx).toBe(first.idx)
    expect(second.body_idx).toBe("npm 打 包 脚 本 2")
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("backfills rows whose index was rebuilt over an empty body_idx", async () => {
    // Field state of 2026-12-06: every row had body_idx = '' and memory_fts_idx had been
    // rebuilt from that column under the old fallback triggers; the next init died with
    // SQLITE_CORRUPT_VTAB on the first backfill UPDATE.
    const root = process.env.TMPDIR ?? "/home/hank/Desktop/developer/build-worktrees/suite-tmp"
    const dir = await fs.mkdtemp(path.join(root, "mem-cjk-empty-"))
    const file = path.join(dir, "db.sqlite")
    const boot = async (seed: boolean) => {
      const dbLayer = Database.layerFromPath(file)
      const combined = Layer.merge(
        (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
          Layer.provide(dbLayer),
          Layer.provide(makeConfigLayer()),
        ),
        dbLayer,
      )
      return Effect.runPromise(
        Effect.gen(function* () {
          const memory = yield* MemoryService
          if (seed) {
            yield* memory.add({ scope: "global", type: "concept", body: "checkpoint anchor npm打包脚本2" })
            return [] as unknown[]
          }
          return yield* memory.search({ query: "打包" })
        }).pipe(Effect.provide(combined), Effect.scoped) as Effect.Effect<unknown[]>,
      )
    }
    await boot(true)
    const raw = new BunSqlite(file)
    raw.run("DROP TRIGGER IF EXISTS memory_fts_ai")
    raw.run("DROP TRIGGER IF EXISTS memory_fts_ad")
    raw.run("DROP TRIGGER IF EXISTS memory_fts_au")
    raw.run("UPDATE memory_fts SET body_idx = ''")
    raw.run("INSERT INTO memory_fts_idx(memory_fts_idx) VALUES('rebuild')")
    raw.run(`CREATE TRIGGER memory_fts_au AFTER UPDATE ON memory_fts BEGIN
      INSERT INTO memory_fts_idx(memory_fts_idx, rowid, body_idx) VALUES('delete', old.id, CASE WHEN old.body_idx = '' THEN old.body ELSE old.body_idx END);
      INSERT INTO memory_fts_idx(rowid, body_idx) VALUES (new.id, CASE WHEN new.body_idx = '' THEN new.body ELSE new.body_idx END);
    END`)
    raw.close()
    const hits = await boot(false)
    expect(hits.length).toBeGreaterThanOrEqual(1)
    const check = new BunSqlite(file)
    check.run("INSERT INTO memory_fts_idx(memory_fts_idx) VALUES('integrity-check')")
    expect(check.query("SELECT count(*) AS c FROM memory_fts WHERE body_idx = ''").get()).toEqual({ c: 0 })
    check.close()
    await fs.rm(dir, { recursive: true, force: true })
  })

  test("rebuilds a legacy FTS index that predates body_idx", async () => {
    const root = process.env.TMPDIR ?? "/home/hank/Desktop/developer/build-worktrees/suite-tmp"
    const dir = await fs.mkdtemp(path.join(root, "mem-cjk-legacy-"))
    const file = path.join(dir, "db.sqlite")
    const boot = async () => {
      const dbLayer = Database.layerFromPath(file)
      const combined = Layer.merge(
        (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
          Layer.provide(dbLayer),
          Layer.provide(makeConfigLayer()),
        ),
        dbLayer,
      )
      return Effect.runPromise(
        Effect.gen(function* () {
          const memory = yield* MemoryService
          const database = yield* Database.Service
          yield* memory.add({ scope: "global", type: "concept", body: "npm打包脚本2" })
          const columns = yield* database.db
            .all<{ name: string }>(sql`SELECT name FROM pragma_table_info('memory_fts_idx')`)
            .pipe(Effect.orDie)
          return columns.map((column) => column.name)
        }).pipe(Effect.provide(combined), Effect.scoped) as Effect.Effect<string[]>,
      )
    }
    await boot()
    const raw = new BunSqlite(file)
    raw.exec("DROP TABLE IF EXISTS memory_fts_idx")
    raw.exec(
      "CREATE VIRTUAL TABLE memory_fts_idx USING fts5(body, content='memory_fts', content_rowid='id', tokenize='unicode61 remove_diacritics 1')",
    )
    raw.close()
    const columns = await boot()
    expect(columns).toContain("body_idx")
    await fs.rm(dir, { recursive: true, force: true })
  })
})
