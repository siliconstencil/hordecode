// @ts-nocheck
import { afterAll, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { existsSync, mkdtempSync, rmSync } from "fs"
import * as fs from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { randomUUID } from "crypto"
import { sql } from "drizzle-orm"
import { MemoryFtsTable } from "./fts.sql"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { memoryLockDeps } from "./test-deps"
import { forgetMemory } from "./forget"
import { reconcileMemory } from "./reconcile"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { Service as EmbeddingService } from "./embedding/service"
import { Service as VectorStoreService, createTestStore } from "./embedding/vector-store"

const scratch = mkdtempSync(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "memory-forget-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function makeConfigLayer(overrides: Record<string, unknown> = {}) {
  const stub = {
    get: () => Effect.succeed({ memory: {}, ...overrides } as any),
    getGlobal: () => Effect.succeed({} as any),
    getConsoleState: () => Effect.succeed({} as any),
    update: () => Effect.succeed(undefined),
    updateGlobal: () => Effect.succeed({} as any),
    invalidate: () => Effect.succeed(undefined),
    directories: () => Effect.succeed([] as string[]),
    waitForDependencies: () => Effect.succeed(undefined),
  } as unknown as Config.Interface
  return Layer.succeed(Config.Service, stub)
}

async function withMemoryService<A>(
  fn: (memory: MemoryService.Interface, db: any) => Effect.Effect<A, any, any>,
  configOverrides: Record<string, unknown> = {},
): Promise<A> {
  const dbLayer = Database.layerFromPath(":memory:") as Layer.Layer<Database.Service, never, never>
  const configLayer = makeConfigLayer(configOverrides)
  const memProvided = (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
    Layer.provide(dbLayer),
    Layer.provide(configLayer),
    Layer.provide(memoryLockDeps),
  )
  const combined = Layer.merge(memProvided, dbLayer)
  const program = Effect.gen(function* () {
    const memory = yield* MemoryService
    const database = yield* Database.Service
    return yield* fn(memory, database.db)
  }).pipe(Effect.provide(combined), Effect.scoped)
  return Effect.runPromise(program)
}

function vectorFor(text: string) {
  const v = new Float32Array(4)
  v[text.includes("alpha") ? 0 : text.includes("beta") ? 1 : 2] = 1
  return v
}

function fakeEmbedding() {
  const state = { ready: false }
  const impl = {
    available: Effect.sync(() => state.ready),
    state: Effect.sync(() => (state.ready ? "ready" : "loading")),
    model: Effect.succeed("fake-embedder"),
    embed: (text: string) => Effect.sync(() => (state.ready ? vectorFor(text) : new Float32Array(0))),
    embedBatch: (texts: string[]) => Effect.sync(() => texts.map((t) => (state.ready ? vectorFor(t) : new Float32Array(0)))),
  }
  return { state, layer: Layer.succeed(EmbeddingService, impl as never), impl }
}

async function withVectorStack<A>(fn: (ctx: Record<string, any>) => Effect.Effect<A, any, any>): Promise<A> {
  const emb = fakeEmbedding()
  const store = createTestStore()
  const dbLayer = Database.layerFromPath(":memory:")
  const deps = Layer.mergeAll(dbLayer, makeConfigLayer({ memory: { embedding: true } }), emb.layer, Layer.succeed(VectorStoreService, store))
  const all = Layer.merge(memoryLayer.pipe(Layer.provide(Layer.mergeAll(deps, memoryLockDeps))), deps)
  const program = Effect.gen(function* () {
    const mem = yield* MemoryService
    const database = yield* Database.Service
    return yield* fn({ mem, db: database.db, emb, store })
  }).pipe(Effect.provide(all), Effect.scoped)
  return Effect.runPromise(program as Effect.Effect<A, never, never>)
}

const memoryPath = (db: any, id: number) =>
  db
    .select({ path: MemoryFtsTable.path })
    .from(MemoryFtsTable)
    .where(sql`${MemoryFtsTable.id} = ${id}`)
    .get()
    .pipe(Effect.map((row: any) => row?.path as string))

const forget = (memory: MemoryService.Interface, id: number, extra: Record<string, unknown> = {}) =>
  (memory as any).forget({
    id,
    projectKey: "proj-forget",
    sessionIDs: ["ses-forget"],
    agent: "build",
    sessionID: "ses-forget",
    ...extra,
  })

const token = () => `forget${randomUUID().replace(/-/g, "")}`

describe("memory_forget archive", () => {
  test("archives the file and sidecar, removes the row, and reconcile does not resurrect it", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        const word = token()
        const added = yield* (memory as any).add({ scope: "projects", scope_id: "proj-forget", type: "concept", body: `archived ${word}` })
        const original = yield* memoryPath(db, added.id)
        const result = yield* forget(memory, added.id)

        expect(result.mode).toBe("archive")
        expect(result.file_missing).toBe(false)
        expect(result.archived_path?.endsWith(".md.archived")).toBe(true)
        expect(result.sidecar_path?.endsWith("metadata.json")).toBe(true)
        expect(existsSync(original)).toBe(false)
        expect(existsSync(result.archived_path!)).toBe(true)
        const sidecar = JSON.parse(yield* Effect.promise(() => fs.readFile(result.sidecar_path!, "utf8")))
        expect(sidecar.id).toBe(added.id)
        expect(sidecar.path).toBe(original)
        expect(sidecar.archived_path).toBe(result.archived_path)

        expect(yield* (memory as any).search({ query: word, reconcileOnSearch: false })).toHaveLength(0)
        yield* reconcileMemory({ hordecode: yield* memory.root() }, db)
        expect(yield* (memory as any).search({ query: word, reconcileOnSearch: false })).toHaveLength(0)

        yield* Effect.promise(() => fs.rename(result.archived_path!, original))
        yield* reconcileMemory({ hordecode: yield* memory.root() }, db)
        const restored = yield* (memory as any).search({ query: word, reconcileOnSearch: false })
        expect(restored.map((hit: any) => hit.path)).toContain(original)
        yield* Effect.promise(() => fs.rm(original, { force: true }))
      }),
    )
  })

  test("dropping the row removes its vector", async () => {
    await withVectorStack(({ mem, db, emb, store }) =>
      Effect.gen(function* () {
        emb.state.ready = true
        const word = token()
        const added = yield* mem.add({ scope: "projects", scope_id: "proj-forget", type: "concept", body: `alpha ${word}` })
        expect(store.cache.has(String(added.id))).toBe(true)
        yield* forget(mem, added.id)
        expect(store.cache.has(String(added.id))).toBe(false)
        const original = yield* memoryPath(db, added.id)
        const hits = yield* mem.search({ query: "alpha", reconcileOnSearch: false })
        expect(hits.map((hit: any) => hit.path)).not.toContain(original)
      }),
    )
  })

  test("drops the entity rows for the id", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        const added = yield* (memory as any).add({ scope: "projects", scope_id: "proj-forget", type: "concept", body: "alpha-beta gamma AcmeCorp" })
        const before = yield* db.all(sql`SELECT COUNT(*) AS n FROM memory_entities WHERE memory_id = ${added.id}`)
        expect(Number(before[0].n)).toBeGreaterThan(0)
        yield* forget(memory, added.id)
        const after = yield* db.all(sql`SELECT COUNT(*) AS n FROM memory_entities WHERE memory_id = ${added.id}`)
        expect(Number(after[0].n)).toBe(0)
      }),
    )
  })

  test("removes a row whose file is already gone", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        const added = yield* (memory as any).add({ scope: "projects", scope_id: "proj-forget", type: "concept", body: "missing file body" })
        const original = yield* memoryPath(db, added.id)
        yield* Effect.promise(() => fs.unlink(original))
        const result = yield* forget(memory, added.id)
        expect(result.file_missing).toBe(true)
        expect(result.archived_path).toBeUndefined()
        const rows = yield* db.select().from(MemoryFtsTable).where(sql`${MemoryFtsTable.id} = ${added.id}`).all()
        expect(rows).toHaveLength(0)
      }),
    )
  })

  test("a second call fails after the row is gone", async () => {
    await withMemoryService((memory) =>
      Effect.gen(function* () {
        const added = yield* (memory as any).add({ scope: "projects", scope_id: "proj-forget", type: "concept", body: "second forget body" })
        yield* forget(memory, added.id)
        const error = yield* Effect.flip(forget(memory, added.id))
        expect(String(error)).toContain("not found")
      }),
    )
  })
})

describe("memory_forget hard", () => {
  test("removes the row and file; search, dump, reconcile and gc leave them gone", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        const root = mkdtempSync(path.join(scratch, "hard-"))
        const word = token()
        const original = path.join(root, "projects", "proj-forget", "concept", `${word}.md`)
        yield* Effect.promise(() => fs.mkdir(path.dirname(original), { recursive: true }))
        yield* Effect.promise(() => fs.writeFile(original, `hard ${word}`, "utf8"))
        const added = yield* db
          .insert(MemoryFtsTable)
          .values({
            path: original,
            scope: "projects",
            scope_id: "proj-forget",
            type: "concept",
            body: `hard ${word}`,
            fingerprint: `fp-${word}`,
            last_indexed_at: Date.now(),
            embedding: null,
          })
          .returning({ id: MemoryFtsTable.id })
          .get()
        const before = yield* (memory as any).dump({})
        const result = yield* forgetMemory({
          db,
          root,
          id: added.id,
          mode: "hard",
          projectKey: "proj-forget",
          sessionIDs: ["ses-forget"],
          agent: "build",
          sessionID: "ses-forget",
        })

        expect(result.mode).toBe("hard")
        expect(result.archived_path).toBeUndefined()
        expect(existsSync(original)).toBe(false)
        expect(yield* db.select().from(MemoryFtsTable).where(sql`${MemoryFtsTable.id} = ${added.id}`).all()).toHaveLength(0)
        expect(yield* (memory as any).search({ query: word, reconcileOnSearch: false })).toHaveLength(0)
        expect((yield* (memory as any).dump({})).total).toBe(before.total - 1)

        const reconcile = yield* reconcileMemory({ hordecode: root }, db)
        expect(reconcile.indexed).toBe(0)
        const gc = yield* (memory as any).gc()
        expect(gc.totalRemoved).toBe(0)
      }),
    )
  })
})

describe("memory_forget scope policy", () => {
  test("allows the current project and current session, refuses global and foreign rows without confirm_foreign", async () => {
    await withMemoryService((memory) =>
      Effect.gen(function* () {
        const current = yield* (memory as any).add({ scope: "projects", scope_id: "proj-forget", type: "concept", body: "current project" })
        yield* forget(memory, current.id)

        const session = yield* (memory as any).add({ scope: "sessions", scope_id: "ses-forget", type: "concept", body: "current session" })
        yield* forget(memory, session.id)

        const parent = yield* (memory as any).add({ scope: "sessions", scope_id: "ses-parent", type: "concept", body: "parent session" })
        yield* forget(memory, parent.id, { sessionIDs: ["ses-forget", "ses-parent"] })

        const global = yield* (memory as any).add({ scope: "global", type: "concept", body: "global row" })
        const globalError = yield* Effect.flip(forget(memory, global.id))
        expect(String(globalError)).toContain("confirm_foreign")
        yield* forget(memory, global.id, { confirmForeign: true })

        const foreign = yield* (memory as any).add({ scope: "projects", scope_id: "other-project", type: "concept", body: "foreign row" })
        const foreignError = yield* Effect.flip(forget(memory, foreign.id))
        expect(String(foreignError)).toContain("confirm_foreign")
        yield* forget(memory, foreign.id, { confirmForeign: true })

        const foreignSession = yield* (memory as any).add({ scope: "sessions", scope_id: "ses-other", type: "concept", body: "foreign session" })
        const sessionError = yield* Effect.flip(forget(memory, foreignSession.id))
        expect(String(sessionError)).toContain("confirm_foreign")
        yield* forget(memory, foreignSession.id, { confirmForeign: true })
      }),
    )
  })

  test("refuses episodic rows in v1", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        const row = yield* db
          .insert(MemoryFtsTable)
          .values({
            path: path.join(yield* memory.root(), "episodic", "thread-1", "episode.md"),
            scope: "episodic",
            scope_id: "thread-1",
            type: "episodic",
            body: "episodic body",
            fingerprint: "fp-episodic",
            last_indexed_at: Date.now(),
            embedding: null,
          })
          .returning({ id: MemoryFtsTable.id })
          .get()
        const error = yield* Effect.flip(forget(memory, row.id))
        expect(String(error)).toContain("episodic")
      }),
    )
  })

  test("dry run previews without touching the row, file or archive", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        const added = yield* (memory as any).add({ scope: "projects", scope_id: "proj-forget", type: "concept", body: "dry run body" })
        const original = yield* memoryPath(db, added.id)
        const before = yield* Effect.promise(() => fs.stat(original))
        const result = yield* forget(memory, added.id, { dryRun: true })
        expect(result.dry_run).toBe(true)
        expect(result.archived_path).toBeUndefined()
        expect(result.path).toBe(original)
        expect(result.scope).toBe("projects")
        expect(result.type).toBe("concept")
        expect(result.bytes).toBe(before.size)
        expect(existsSync(original)).toBe(true)
        const after = yield* Effect.promise(() => fs.stat(original))
        expect(after.mtimeMs).toBe(before.mtimeMs)
        const rows = yield* db.select().from(MemoryFtsTable).where(sql`${MemoryFtsTable.id} = ${added.id}`).all()
        expect(rows).toHaveLength(1)
      }),
    )
  })
})

describe("memory_forget MA1-shaped batch", () => {
  test("removes all 26 rows and files and reconcile does not bring them back", async () => {
    await withMemoryService((_memory, db) =>
      Effect.gen(function* () {
        const root = mkdtempSync(path.join(scratch, "ma1-"))
        const rows: Array<{ id: number; path: string }> = []
        const addRow = (relative: string, body: string, type: string) =>
          Effect.gen(function* () {
            const abs = path.join(root, relative)
            yield* Effect.promise(() => fs.mkdir(path.dirname(abs), { recursive: true }))
            yield* Effect.promise(() => fs.writeFile(abs, body, "utf8"))
            const row = yield* db
              .insert(MemoryFtsTable)
              .values({
                path: abs,
                scope: "projects",
                scope_id: "ma1-project",
                type,
                body,
                fingerprint: `fp-${rows.length}`,
                last_indexed_at: Date.now(),
                embedding: null,
              })
              .returning({ id: MemoryFtsTable.id })
              .get()
            rows.push({ id: row.id, path: abs })
          })
        for (let i = 0; i < 21; i++) yield* addRow(`projects/ma1-project/fact/fact-${i}.md`, `ma1 fact ${i}`, "free")
        yield* addRow("projects/ma1-project/MEMORY.md", "ma1 project memory", "memory")
        yield* addRow("projects/ma1-project/checkpoint-1.md", "ma1 checkpoint 1", "checkpoint")
        yield* addRow("projects/ma1-project/checkpoint-2.md", "ma1 checkpoint 2", "checkpoint")
        yield* addRow("projects/ma1-project/notes/notes-1.md", "ma1 notes 1", "notes")
        yield* addRow("projects/ma1-project/notes/notes-2.md", "ma1 notes 2", "notes")
        expect(rows).toHaveLength(26)

        for (const row of rows)
          yield* forgetMemory({
            db,
            root,
            id: row.id,
            projectKey: "ma1-project",
            sessionIDs: ["ses-ma1"],
            agent: "build",
            sessionID: "ses-ma1",
          })

        const left = yield* db.all(sql`SELECT COUNT(*) AS n FROM memory_fts WHERE path LIKE ${`${root}%`}`)
        expect(Number(left[0].n)).toBe(0)
        for (const row of rows) expect(existsSync(row.path)).toBe(false)
        const pass = yield* reconcileMemory({ hordecode: root }, db)
        expect(pass.indexed).toBe(0)
        const after = yield* db.all(sql`SELECT COUNT(*) AS n FROM memory_fts WHERE path LIKE ${`${root}%`}`)
        expect(Number(after[0].n)).toBe(0)
      }),
    )
  })
})
