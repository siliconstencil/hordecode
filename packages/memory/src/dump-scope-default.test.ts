import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { memoryLockDeps } from "./test-deps"
import type { Interface as MemoryInterface, MemoryDumpResult } from "./service"
import { MemoryFtsTable } from "./fts.sql"
import { Database, type Interface as DatabaseInterface } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"

function makeConfigLayer() {
  const stub = {
    get: () => Effect.succeed({ memory: {} } as any),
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
  fn: (memory: MemoryInterface, db: DatabaseInterface["db"]) => Effect.Effect<A, unknown, unknown>,
): Promise<A> {
  const dbLayer = Database.layerFromPath(":memory:") as Layer.Layer<Database.Service, never, never>
  const configLayer = makeConfigLayer()
  const provided = memoryLayer.pipe(Layer.provide(dbLayer), Layer.provide(configLayer), Layer.provide(memoryLockDeps))
  const program = Effect.gen(function* () {
    const memory = yield* MemoryService
    const database = yield* Database.Service
    return yield* fn(memory, database.db)
  }).pipe(Effect.provide(Layer.merge(provided, dbLayer)), Effect.scoped)
  return Effect.runPromise(program as Effect.Effect<A, unknown, never>)
}

const PROJECT_A = "project-a-key"
const PROJECT_B = "project-b-key"

const seed = (db: DatabaseInterface["db"]) =>
  Effect.gen(function* () {
    const rows = [
      { path: "global.md", scope: "global", scope_id: "", type: "free", body: "g", fingerprint: "fg", last_indexed_at: 1 },
      { path: "project-a.md", scope: "projects", scope_id: PROJECT_A, type: "free", body: "a", fingerprint: "fa", last_indexed_at: 2 },
      { path: "project-b.md", scope: "projects", scope_id: PROJECT_B, type: "free", body: "b", fingerprint: "fb", last_indexed_at: 3 },
      { path: "session-1.md", scope: "sessions", scope_id: "s1", type: "free", body: "s", fingerprint: "fs", last_indexed_at: 4 },
    ]
    for (const row of rows) yield* db.insert(MemoryFtsTable).values(row).pipe(Effect.orDie)
  })

const keys = (nodes: Array<{ scope: string; scope_id: string }>) => nodes.map((node) => `${node.scope}/${node.scope_id}`).sort()

describe("memory dump default scope", () => {
  test("unscoped dump covers the current project and global only", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({ defaultProjectId: PROJECT_A })
      }),
    )
    expect(keys(result.nodes)).toEqual(["global/", `projects/${PROJECT_A}`])
    expect(result.total).toBe(2)
  })

  test("scope=projects without a scope_id uses the current project", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({ scope: "projects", defaultProjectId: PROJECT_A })
      }),
    )
    expect(keys(result.nodes)).toEqual([`projects/${PROJECT_A}`])
    expect(result.total).toBe(1)
  })

  test("an explicit scope_id still reaches another project", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({ scope: "projects", scope_id: PROJECT_B, defaultProjectId: PROJECT_A })
      }),
    )
    expect(keys(result.nodes)).toEqual([`projects/${PROJECT_B}`])
    expect(result.total).toBe(1)
  })

  test("total counts the filtered rows, not all rows", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({ defaultProjectId: PROJECT_A, limit: 1 })
      }),
    )
    expect(result.nodes.length).toBe(1)
    expect(result.total).toBe(2)
  })
})
