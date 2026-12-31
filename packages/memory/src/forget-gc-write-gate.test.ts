// REV1 I7: memory.disable_write is the read-only switch for every mutation.
// forget (archive and hard) and gc mutate the index, so they follow the switch;
// a dry-run preview does not mutate and stays available.

import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import path from "node:path"
import { MemoryFtsTable } from "./fts.sql"
import { Service as MemoryService, layer as memoryLayer, type Interface as MemoryInterface } from "./service"
import { memoryLockDeps } from "./test-deps"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { Global } from "@opencode-ai/core/global"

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
  fn: (memory: MemoryInterface, db: any) => Effect.Effect<A, any, any>,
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
  return Effect.runPromise(program as unknown as Effect.Effect<A, never, never>)
}

const projectKey = "proj-gate"
const memoryPathFor = (name: string) => path.join(Global.Path.memory, "projects", projectKey, name)

const insertRow = (db: any, input: { path: string; body: string; fingerprint: string }) =>
  db
    .insert(MemoryFtsTable)
    .values({
      path: input.path,
      scope: "projects",
      scope_id: projectKey,
      type: "concept",
      body: input.body,
      fingerprint: input.fingerprint,
      last_indexed_at: Date.now(),
    })
    .run()
    .pipe(Effect.orDie)

const countRows = (db: any) =>
  db.all(`SELECT COUNT(*) as total FROM memory_fts`).pipe(
    Effect.map((rows: { total: number }[]) => rows[0]?.total ?? 0),
    Effect.orDie,
  )

const forgetInput = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  projectKey,
  sessionIDs: [],
  agent: "main",
  sessionID: "ses_gate",
  ...extra,
})

describe("memory_forget honors memory.disable_write", () => {
  test("archive refusal leaves the row untouched", async () => {
    await withMemoryService(
      (memory, db) =>
        Effect.gen(function* () {
          yield* insertRow(db, { path: memoryPathFor("archive.md"), body: "gate archive", fingerprint: "fp-archive" })
          const [row] = yield* db.select().from(MemoryFtsTable).all().pipe(Effect.orDie)
          const outcome = yield* memory.forget(forgetInput(row.id, { mode: "archive" })).pipe(
            Effect.map(() => "forgot" as const),
            Effect.catch(() => Effect.succeed("refused" as const)),
          )
          expect(outcome).toBe("refused")
          expect(yield* countRows(db)).toBe(1)
        }),
      { memory: { disable_write: true } },
    )
  })

  test("hard refusal leaves the row untouched", async () => {
    await withMemoryService(
      (memory, db) =>
        Effect.gen(function* () {
          yield* insertRow(db, { path: memoryPathFor("hard.md"), body: "gate hard", fingerprint: "fp-hard" })
          const [row] = yield* db.select().from(MemoryFtsTable).all().pipe(Effect.orDie)
          const outcome = yield* memory.forget(forgetInput(row.id, { mode: "hard" })).pipe(
            Effect.map(() => "forgot" as const),
            Effect.catch(() => Effect.succeed("refused" as const)),
          )
          expect(outcome).toBe("refused")
          expect(yield* countRows(db)).toBe(1)
        }),
      { memory: { disable_write: true } },
    )
  })

  test("dry_run preview is still allowed and does not mutate", async () => {
    await withMemoryService(
      (memory, db) =>
        Effect.gen(function* () {
          yield* insertRow(db, { path: memoryPathFor("preview.md"), body: "gate preview", fingerprint: "fp-preview" })
          const [row] = yield* db.select().from(MemoryFtsTable).all().pipe(Effect.orDie)
          const preview = yield* memory.forget(forgetInput(row.id, { dryRun: true }))
          expect(preview.dry_run).toBe(true)
          expect(yield* countRows(db)).toBe(1)
        }),
      { memory: { disable_write: true } },
    )
  })

  test("writes still work when the switch is off", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* insertRow(db, { path: memoryPathFor("ok.md"), body: "gate ok", fingerprint: "fp-ok" })
        const [row] = yield* db.select().from(MemoryFtsTable).all().pipe(Effect.orDie)
        yield* memory.forget(forgetInput(row.id, { mode: "archive" }))
        expect(yield* countRows(db)).toBe(0)
      }),
    )
  })
})

describe("memory_gc honors memory.disable_write", () => {
  test("gc refusal leaves duplicate rows untouched", async () => {
    await withMemoryService(
      (memory, db) =>
        Effect.gen(function* () {
          yield* insertRow(db, { path: memoryPathFor("dup-a.md"), body: "dup", fingerprint: "fp-dup" })
          yield* insertRow(db, { path: memoryPathFor("dup-b.md"), body: "dup", fingerprint: "fp-dup" })
          const outcome = yield* memory.gc().pipe(
            Effect.map(() => "ran" as const),
            Effect.catch(() => Effect.succeed("refused" as const)),
          )
          expect(outcome).toBe("refused")
          expect(yield* countRows(db)).toBe(2)
        }),
      { memory: { disable_write: true } },
    )
  })

  test("gc still deduplicates when the switch is off", async () => {
    await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* insertRow(db, { path: memoryPathFor("dup-c.md"), body: "dup", fingerprint: "fp-dup" })
        yield* insertRow(db, { path: memoryPathFor("dup-d.md"), body: "dup", fingerprint: "fp-dup" })
        const result = yield* memory.gc()
        expect(result.removedDuplicates).toBe(1)
        expect(yield* countRows(db)).toBe(1)
      }),
    )
  })
})
