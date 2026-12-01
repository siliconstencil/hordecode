// @ts-nocheck
import { afterAll, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "fs"
import * as fs from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { MemoryFtsTable } from "./fts.sql"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { migrateProjectMemoryKey } from "./migrate-project"

const OLD = "a".repeat(40)
const NEW = "b".repeat(40)
const scratch = mkdtempSync(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "memory-migrate-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

function caseRoot(name: string) {
  const base = mkdtempSync(path.join(scratch, `${name}-`))
  const root = path.join(base, "memory")
  mkdirSync(root)
  return root
}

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

function run<A>(fn: (ctx: { db: any; memory: MemoryService.Interface }) => Promise<A>): Promise<A> {
  const dbLayer = Database.layerFromPath(":memory:") as Layer.Layer<Database.Service, never, never>
  const memProvided = (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
    Layer.provide(dbLayer),
    Layer.provide(makeConfigLayer()),
  )
  const combined = Layer.merge(memProvided, dbLayer)
  const program = Effect.gen(function* () {
    const database = yield* Database.Service
    const memory = yield* MemoryService
    return yield* Effect.promise(() => fn({ db: database.db, memory }))
  }).pipe(Effect.provide(combined), Effect.scoped)
  return Effect.runPromise(program)
}

async function seed(root: string, db: any, rel: string, body: string, scopeID = OLD) {
  const file = path.join(root, "projects", scopeID, rel)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, body, "utf8")
  await Effect.runPromise(
    db
      .insert(MemoryFtsTable)
      .values({
        path: file,
        scope: "projects",
        scope_id: scopeID,
        type: rel.startsWith("tasks/") ? "progress" : "memory",
        body,
        fingerprint: `fp-${scopeID}-${rel}`,
        last_indexed_at: Date.now(),
        embedding: null,
      })
      .run(),
  )
  return file
}

const migrate = (root: string, db: any, dryRun = false) =>
  migrateProjectMemoryKey({ db, root, oldID: OLD, newID: NEW, dryRun })

describe("project memory id migration", () => {
  test("dry run reports the plan and writes nothing", async () => {
    await run(async ({ db }) => {
      const root = caseRoot("dry")
      await seed(root, db, "MEMORY.md", "dry run body")
      const result = await migrate(root, db, true)

      expect(result.dry_run).toBe(true)
      expect(result.files).toHaveLength(1)
      expect(result.files[0].action).toBe("copy")
      expect(result.bytes).toBeGreaterThan(0)
      expect(existsSync(path.join(root, "projects", OLD))).toBe(true)
      expect(existsSync(path.join(root, "projects", NEW))).toBe(false)
      const rows = await Effect.runPromise(db.select().from(MemoryFtsTable).all())
      expect(rows[0].scope_id).toBe(OLD)
    })
  })

  test("moves rows and files to the new project key", async () => {
    await run(async ({ db, memory }) => {
      const root = caseRoot("move")
      await seed(root, db, "MEMORY.md", "migrated durable")
      await seed(root, db, "tasks/1/progress.md", "progress body")
      const result = await migrate(root, db)

      expect(result.files).toHaveLength(2)
      expect(result.rows).toHaveLength(2)
      expect(existsSync(path.join(root, "projects", OLD))).toBe(false)
      expect(existsSync(path.join(root, "projects", NEW, "MEMORY.md"))).toBe(true)
      expect(existsSync(path.join(root, "projects", NEW, "tasks", "1", "progress.md"))).toBe(true)

      const rows = await Effect.runPromise(db.select().from(MemoryFtsTable).all())
      expect(rows.every((row) => row.scope_id === NEW)).toBe(true)
      expect(rows.every((row) => row.path.includes(path.join("projects", NEW)))).toBe(true)

      const hits = await Effect.runPromise(
        memory.search({ query: "migrated", scope: "projects", scope_id: NEW, reconcileOnSearch: false }),
      )
      expect(hits).toHaveLength(1)
      expect(hits[0]!.path).toContain(path.join("projects", NEW))
    })
  })

  test("keeps the target MEMORY.md and suffixes the incoming one", async () => {
    await run(async ({ db }) => {
      const root = caseRoot("collision")
      const target = path.join(root, "projects", NEW, "MEMORY.md")
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, "target", "utf8")
      await seed(root, db, "MEMORY.md", "incoming")
      const suffixed = path.join(root, "projects", NEW, `MEMORY-history-${OLD.slice(0, 8)}.md`)

      const result = await migrate(root, db)
      expect(result.collisions).toHaveLength(1)
      expect(await fs.readFile(target, "utf8")).toBe("target")
      expect(await fs.readFile(suffixed, "utf8")).toBe("incoming")
      const rows = await Effect.runPromise(db.select().from(MemoryFtsTable).all())
      expect(rows[0].path).toBe(suffixed)
    })
  })

  test("archives the old tree with a sidecar", async () => {
    await run(async ({ db }) => {
      const root = caseRoot("archive")
      const oldFile = await seed(root, db, "MEMORY.md", "archive body")
      const result = await migrate(root, db)

      expect(result.archived_path).toBeTruthy()
      expect(result.sidecar_path).toBeTruthy()
      expect(existsSync(path.join(result.archived_path!, "MEMORY.md"))).toBe(true)
      const sidecar = JSON.parse(await fs.readFile(result.sidecar_path!, "utf8"))
      expect(sidecar.old_id).toBe(OLD)
      expect(sidecar.new_id).toBe(NEW)
      expect(sidecar.files.some((file: any) => file.from === oldFile)).toBe(true)
      expect(sidecar.files.some((file: any) => file.to.includes(path.join("projects", NEW)))).toBe(true)
    })
  })

  test("is idempotent on a second apply", async () => {
    await run(async ({ db }) => {
      const root = caseRoot("idempotent")
      await seed(root, db, "MEMORY.md", "idempotent body")
      const first = await migrate(root, db)
      const second = await migrate(root, db)

      expect(second.files).toHaveLength(0)
      expect(second.rows).toHaveLength(0)
      expect(second.archived_path).toBeUndefined()
      expect(existsSync(first.archived_path!)).toBe(true)
      const rows = await Effect.runPromise(db.select().from(MemoryFtsTable).all())
      expect(rows).toHaveLength(1)
      expect(rows[0].scope_id).toBe(NEW)
    })
  })
})
