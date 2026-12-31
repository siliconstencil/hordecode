import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { describe, expect, test } from "bun:test"
import { Database as BunSqlite } from "bun:sqlite"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import * as fs from "fs/promises"
import os from "os"
import path from "path"
import * as MemoryModule from "./service"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { Service as EmbeddingService } from "./embedding/service"
import { Service as VectorStoreService, createTestStore } from "./embedding/vector-store"

const lockLayer = AppNodeBuilder.build(LayerNode.group([FSUtil.node, EffectFlock.node]))

function configLayer(memory: Record<string, unknown>) {
  return Layer.succeed(Config.Service, {
    get: () => Effect.succeed({ memory } as never),
    getGlobal: () => Effect.succeed({} as never),
    getConsoleState: () => Effect.succeed({ consoleManagedProviders: [], activeOrgName: undefined, switchableOrgCount: 0 } as never),
    update: () => Effect.succeed(undefined as never),
    updateGlobal: () => Effect.succeed({} as never),
    invalidate: () => Effect.succeed(undefined as never),
    directories: () => Effect.succeed([] as never),
    waitForDependencies: () => Effect.succeed(undefined as never),
  } as never)
}

const embedding = Layer.succeed(EmbeddingService, {
  available: Effect.succeed(true),
  state: Effect.succeed("ready" as never),
  model: Effect.succeed("test" as never),
  embed: () => Effect.succeed(new Float32Array([1, 0, 0])),
  embedBatch: (texts: string[]) => Effect.succeed(texts.map(() => new Float32Array([1, 0, 0]))),
} as never)

type Mem = {
  add: (i: unknown) => Effect.Effect<{ id: number }>
  search: (i: unknown) => Effect.Effect<Array<{ id: number }>>
  searchWithMode: (i: unknown) => Effect.Effect<{ mode: string; hits: Array<{ id: number }> }>
}

function app(file: string, vectors: boolean, store = createTestStore()) {
  const base = Layer.mergeAll(Database.layerFromPath(file), configLayer({ embedding: vectors }), lockLayer)
  const deps = vectors ? Layer.mergeAll(base, embedding, Layer.succeed(VectorStoreService, store)) : base
  return Layer.merge(MemoryModule.layer.pipe(Layer.provide(deps)), deps)
}

function run<A>(file: string, vectors: boolean, store: ReturnType<typeof createTestStore>, fn: (mem: Mem) => Effect.Effect<A, never, Database.Service>) {
  return Effect.gen(function* () {
    const mem = (yield* MemoryModule.Service) as unknown as Mem
    return yield* fn(mem)
  }).pipe(Effect.provide(app(file, vectors, store)), Effect.scoped, Effect.runPromise) as unknown as Promise<A>
}

// Page header and cell pointers stay valid, the oldest cell payload (FTS5 bookkeeping rows) is damaged:
// SQLite reports "malformed" when the index is read, yet the table can still be dropped and rebuilt.
async function corruptIndexRecord(file: string) {
  await corruptIndexPage(file, 24)
}

function corruptIndexPage(file: string, tail?: number) {
  const db = new BunSqlite(file)
  const pageSize = (db.query("PRAGMA page_size").get() as { page_size: number }).page_size
  const root = (db.query("SELECT rootpage AS r FROM sqlite_master WHERE name = 'memory_fts_idx_data'").get() as { r: number }).r
  db.run("PRAGMA wal_checkpoint(TRUNCATE)")
  db.close()
  return fs.open(file, "r+").then(async (fd) => {
    const length = tail ?? pageSize
    await fd.write(crypto.getRandomValues(new Uint8Array(length)), 0, length, (root - 1) * pageSize + pageSize - length)
    await fd.close()
  })
}

async function corruptedDb(vectors: boolean, mode: "record" | "page" = "record") {
  const dir = await fs.mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), "fts-corrupt-"))
  const file = path.join(dir, "db.sqlite")
  const store = createTestStore()
  const ids = await run(file, vectors, store, (mem) =>
    Effect.gen(function* () {
      const a = yield* mem.add({ scope: "global", type: "concept", body: "zephyrquartz alpha notes" })
      const b = yield* mem.add({ scope: "global", type: "concept", body: "unrelated gamma text" })
      return [a.id, b.id]
    }),
  )
  if (mode === "record") await corruptIndexRecord(file)
  else await corruptIndexPage(file)
  return { dir, file, store, ids }
}

// Hordecode-own search resilience: a malformed FTS index must not crash the tool.
describe("memory search with a corrupted FTS index", () => {
  test("plain scan answers the call and the index is rebuilt", async () => {
    const { dir, file, store, ids } = await corruptedDb(false)
    try {
      const out = await run(file, false, store, (mem) =>
        Effect.gen(function* () {
          const first = yield* mem.searchWithMode({ query: "zephyrquartz" })
          let healed = false
          for (let i = 0; i < 100 && !healed; i++) {
            yield* Effect.promise(() => new Promise((r) => setTimeout(r, 50)))
            const db = yield* Database.Service
            healed = yield* db.db
              .all<{ id: number }>(sql`SELECT rowid AS id FROM memory_fts_idx WHERE memory_fts_idx MATCH 'zephyrquartz'`)
              .pipe(Effect.map((r) => r.length === 1), Effect.catch(() => Effect.succeed(false)))
          }
          const second = yield* mem.search({ query: "zephyrquartz" })
          return { first, healed, second }
        }),
      )
      expect(out.first.hits.map((h) => h.id)).toEqual([ids[0]!])
      expect(out.healed).toBe(true)
      expect(out.second.map((h) => h.id)).toEqual([ids[0]!])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 30000)

  test("a destroyed index page still answers from a plain scan without crashing", async () => {
    const { dir, file, store, ids } = await corruptedDb(false, "page")
    try {
      const out = await run(file, false, store, (mem) =>
        Effect.gen(function* () {
          const a = yield* mem.searchWithMode({ query: "zephyrquartz" })
          const b = yield* mem.searchWithMode({ query: "gamma" })
          return { a: a.hits.map((h) => h.id), b: b.hits.map((h) => h.id) }
        }),
      )
      expect(out.a).toEqual([ids[0]!])
      expect(out.b).toEqual([ids[1]!])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 30000)

  test("vector lane answers the call when vectors are on", async () => {
    const { dir, file, store } = await corruptedDb(true)
    try {
      const out = await run(file, true, store, (mem) => mem.searchWithMode({ query: "zephyrquartz" }))
      expect(out.mode).toBe("hybrid")
      expect(out.hits.length).toBeGreaterThan(0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }, 30000)
})
