// @ts-nocheck
import { afterAll, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "fs"
import * as fs from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { eq, sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { MemoryFtsTable } from "./fts.sql"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { memoryLockDeps } from "./test-deps"
import { migrateProjectMemoryKey } from "./migrate-project"
import { reconcileMemory } from "./reconcile"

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
    Layer.provide(memoryLockDeps),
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
      await seed(root, db, "MEMORY.md", "target", NEW)
      await seed(root, db, "MEMORY.md", "incoming")
      const suffixed = path.join(root, "projects", NEW, `MEMORY-history-${OLD.slice(0, 8)}.md`)

      const result = await migrate(root, db)
      expect(result.collisions).toHaveLength(1)
      expect(await fs.readFile(target, "utf8")).toBe("target")
      expect(await fs.readFile(suffixed, "utf8")).toBe("incoming")
      const rows = await Effect.runPromise(db.select().from(MemoryFtsTable).all())
      expect(rows).toHaveLength(2)
      expect(rows.some((row) => row.path === target)).toBe(true)
      expect(rows.some((row) => row.path === suffixed)).toBe(true)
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

  test("keeps cc rows when a cc root is passed", async () => {
    await run(async ({ db }) => {
      const root = caseRoot("cc")
      const ccBase = path.join(caseRoot("cc-src"), ".claude", "projects")
      const ccFile = path.join(ccBase, "slug", "memory", "note.md")
      await fs.mkdir(path.dirname(ccFile), { recursive: true })
      await fs.writeFile(ccFile, "cc body", "utf8")
      await Effect.runPromise(
        db
          .insert(MemoryFtsTable)
          .values({
            path: ccFile,
            scope: "cc",
            scope_id: "slug",
            type: "free",
            body: "cc body",
            fingerprint: "fp-cc",
            last_indexed_at: Date.now(),
            embedding: null,
          })
          .run(),
      )
      await seed(root, db, "MEMORY.md", "project body")

      const result = await migrateProjectMemoryKey({ db, root, oldID: OLD, newID: NEW, cc: ccBase, dryRun: false })
      const rows = await Effect.runPromise(db.select().from(MemoryFtsTable).where(eq(MemoryFtsTable.scope, "cc")).all())
      expect(rows).toHaveLength(1)
      expect(result.reconciled?.pruned).toBe(0)
    })
  })

  test("reuses the copied file after a crash before archive", async () => {
    await run(async ({ db }) => {
      const root = caseRoot("recover")
      const oldFile = await seed(root, db, "MEMORY.md", "recover body")
      const first = await migrate(root, db)
      const oldDir = path.join(root, "projects", OLD)
      await fs.mkdir(path.dirname(oldFile), { recursive: true })
      await fs.copyFile(path.join(first.archived_path!, "MEMORY.md"), oldFile)

      const stat = await fs.stat(oldFile)
      await Effect.runPromise(
        db.run(
          sql`INSERT OR REPLACE INTO memory_gc_tombstones (path, fingerprint, removed_at) VALUES (${oldFile}, ${`${stat.size}-${stat.mtimeMs}`}, ${Date.now()})`,
        ),
      )
      await Effect.runPromise(reconcileMemory({ hordecode: root }, db))
      const afterReconcile = await Effect.runPromise(db.select().from(MemoryFtsTable).all())
      expect(afterReconcile.filter((row) => row.scope_id === OLD)).toHaveLength(0)

      const second = await migrate(root, db)
      expect(second.files).toHaveLength(1)
      expect(second.files[0]!.action).toBe("reuse")
      expect(second.collisions).toHaveLength(0)
      const names = await fs.readdir(path.join(root, "projects", NEW))
      expect(names.filter((name) => name.includes("history"))).toHaveLength(0)
    })
  })
})
