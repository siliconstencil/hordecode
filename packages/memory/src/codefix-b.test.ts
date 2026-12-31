// @ts-nocheck
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import os from "os"
import path from "path"
import { MemoryFtsTable } from "./fts.sql"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { memoryLockDeps } from "./test-deps"
import { WRITE_SCOPES } from "./paths"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"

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
  const memProvided = (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
    Layer.provide(dbLayer),
    Layer.provide(makeConfigLayer(configOverrides)),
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

const ccPath = path.join(os.homedir(), ".claude", "projects", "proj", "memory", "cc.md")

const seedCcRow = (db: any) =>
  Effect.gen(function* () {
    yield* db
      .insert(MemoryFtsTable)
      .values({
        path: ccPath,
        scope: "cc",
        scope_id: "proj",
        type: "user",
        body: "cc row",
        body_idx: "cc row",
        fingerprint: "cc-row",
        last_indexed_at: 1,
      })
      .run()
    const row = yield* db.select({ id: MemoryFtsTable.id }).from(MemoryFtsTable).get()
    return row.id as number
  })

describe("CODEFIX-B memory write scope", () => {
  test("the single write-scope list excludes cc", () => {
    expect((WRITE_SCOPES as readonly string[])).not.toContain("cc")
  })

  test("memory add refuses the cc scope", async () => {
    const exit = await withMemoryService((memory) =>
      Effect.exit(memory.add({ scope: "cc" as never, scope_id: "proj", type: "user", body: "x" })),
    )
    expect(exit._tag).toBe("Failure")
  })

  test("memory update refuses a cc row even for a type-only change", async () => {
    const exit = await withMemoryService(
      (memory, db) =>
        Effect.gen(function* () {
          const id = yield* seedCcRow(db)
          return yield* Effect.exit(memory.update({ id, type: "feedback" }))
        }),
      { memory: { cc_index: true } },
    )
    expect(exit._tag).toBe("Failure")
  })
})

describe("CODEFIX-B disable_write", () => {
  test("search does not reconcile the index when writing is disabled", async () => {
    const rows = await withMemoryService(
      (memory, db) =>
        Effect.gen(function* () {
          yield* db
            .insert(MemoryFtsTable)
            .values({
              path: "/nonexistent-codefix-b-probe.md",
              scope: "global",
              scope_id: "",
              type: "free",
              body: "probe",
              body_idx: "probe",
              fingerprint: "probe",
              last_indexed_at: 1,
            })
            .run()
          yield* memory.search({ query: "probe", reconcileOnSearch: true })
          const count = yield* db.all<{ cnt: number }>(sql`SELECT COUNT(*) AS cnt FROM memory_fts`)
          return count[0]!.cnt
        }),
      { memory: { disable_write: true } },
    )
    expect(rows).toBe(1)
  })
})
