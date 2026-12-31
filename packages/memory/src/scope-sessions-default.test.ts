// @ts-nocheck
// Scope=sessions without a scope_id is the current project's sessions
// only. A session maps to a project through (project_id, directory); non-git
// projects share project_id "global", so the directory disambiguates them.
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { memoryLockDeps } from "./test-deps"
import type { Interface as MemoryInterface } from "./service"
import { MemoryFtsTable } from "./fts.sql"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { Database, type Interface as DatabaseInterface } from "@opencode-ai/core/database/database"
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

async function withMemoryService<A>(
  fn: (memory: MemoryInterface, db: DatabaseInterface["db"]) => Effect.Effect<A>,
): Promise<A> {
  const dbLayer = Database.layerFromPath(":memory:") as Layer.Layer<Database.Service, never, never>
  const configLayer = makeConfigLayer()
  const provided = (memoryLayer as Layer.Layer<MemoryInterface, never, never>).pipe(
    Layer.provide(dbLayer),
    Layer.provide(configLayer),
    Layer.provide(memoryLockDeps),
  )
  const program = Effect.gen(function* () {
    const memory = yield* MemoryService
    const database = yield* Database.Service
    return yield* fn(memory, database.db)
  }).pipe(Effect.provide(Layer.merge(provided, dbLayer)), Effect.scoped)
  return Effect.runPromise(program as Effect.Effect<A>)
}

const GIT_A = "git-project-a"
const GIT_B = "git-project-b"
const DIR_A1 = "/repo/a"
const DIR_A2 = "/repo/a/packages/x"
const DIR_B1 = "/repo/b"
const NON_GIT_ONE = "/scratch/one"
const NON_GIT_TWO = "/scratch/two"

const PROJECT_A = { projectID: GIT_A, directory: DIR_A1 }
const PROJECT_B = { projectID: GIT_B, directory: DIR_B1 }

const seed = (db: DatabaseInterface["db"]) =>
  Effect.gen(function* () {
    yield* db
      .insert(ProjectTable)
      .values([
        { id: GIT_A, worktree: DIR_A1, sandboxes: [] },
        { id: GIT_B, worktree: DIR_B1, sandboxes: [] },
        { id: "global", worktree: "/", sandboxes: [] },
      ])
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values([
        { id: "ses_a1", project_id: GIT_A, slug: "a1", directory: DIR_A1, title: "a1", version: "test" },
        { id: "ses_a2", project_id: GIT_A, slug: "a2", directory: DIR_A2, title: "a2", version: "test" },
        { id: "ses_b1", project_id: GIT_B, slug: "b1", directory: DIR_B1, title: "b1", version: "test" },
        { id: "ses_g1", project_id: "global", slug: "g1", directory: NON_GIT_ONE, title: "g1", version: "test" },
        { id: "ses_g2", project_id: "global", slug: "g2", directory: NON_GIT_TWO, title: "g2", version: "test" },
      ])
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(MemoryFtsTable)
      .values(
        [
          ["global", "", "isolationfact global memory"],
          ["projects", GIT_A, "isolationfact project a memory"],
          ["sessions", "ses_a1", "isolationfact session a1"],
          ["sessions", "ses_a2", "isolationfact session a2"],
          ["sessions", "ses_b1", "isolationfact session b1"],
          ["sessions", "ses_g1", "isolationfact non git one"],
          ["sessions", "ses_g2", "isolationfact non git two"],
        ].map(([scope, scope_id, body], index) => ({
          path: `/synthetic/${index}.md`,
          scope: scope!,
          scope_id: scope_id!,
          type: "free",
          body: body!,
          body_idx: body!,
          fingerprint: `fp-${index}`,
          last_indexed_at: index + 1,
        })),
      )
      .run()
      .pipe(Effect.orDie)
  })

const seen = (rows: Array<{ scope: string; scope_id: string }>) => rows.map((row) => `${row.scope}/${row.scope_id}`).sort()

describe("memory search scope=sessions default", () => {
  test("returns the current project's sessions only", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.search({
          query: "isolationfact",
          scope: "sessions",
          defaultSessionProject: PROJECT_A,
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["sessions/ses_a1", "sessions/ses_a2"])
  })

  test("an explicit scope_id still reaches another project's session", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.search({
          query: "isolationfact",
          scope: "sessions",
          scope_id: "ses_b1",
          defaultSessionProject: PROJECT_A,
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["sessions/ses_b1"])
  })

  test("non-git sessions are split by directory under the shared global id", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.search({
          query: "isolationfact",
          scope: "sessions",
          defaultSessionProject: { projectID: "global", directory: NON_GIT_ONE },
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["sessions/ses_g1"])
  })

  test("an unscoped search still excludes session rows", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.search({
          query: "isolationfact",
          defaultProjectId: GIT_A,
          defaultSessionProject: PROJECT_A,
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["global/", `projects/${GIT_A}`])
  })
})

describe("memory dump scope=sessions default", () => {
  test("returns the current project's sessions only", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({ scope: "sessions", defaultSessionProject: PROJECT_B })
      }),
    )
    expect(seen(result.nodes)).toEqual(["sessions/ses_b1"])
    expect(result.total).toBe(1)
  })

  test("an explicit scope_id still reaches another project's session", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({ scope: "sessions", scope_id: "ses_a2", defaultSessionProject: PROJECT_B })
      }),
    )
    expect(seen(result.nodes)).toEqual(["sessions/ses_a2"])
  })

  test("non-git sessions are split by directory under the shared global id", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({
          scope: "sessions",
          defaultSessionProject: { projectID: "global", directory: NON_GIT_TWO },
        })
      }),
    )
    expect(seen(result.nodes)).toEqual(["sessions/ses_g2"])
  })
})

describe("non-git directory matching uses the resolved path", () => {
  test("search: a session stored with a trailing slash matches its canonical directory", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        yield* db
          .insert(SessionTable)
          .values([
            { id: "ses_g1_slash", project_id: "global", slug: "g1s", directory: `${NON_GIT_ONE}/`, title: "g1s", version: "test" },
          ])
          .run()
          .pipe(Effect.orDie)
        yield* db
          .insert(MemoryFtsTable)
          .values([
            {
              path: "/synthetic/slash.md",
              scope: "sessions",
              scope_id: "ses_g1_slash",
              type: "free",
              body: "isolationfact trailing slash",
              body_idx: "isolationfact trailing slash",
              fingerprint: "fp-slash",
              last_indexed_at: 99,
            },
          ])
          .run()
          .pipe(Effect.orDie)
        return yield* memory.search({
          query: "isolationfact",
          scope: "sessions",
          defaultSessionProject: { projectID: "global", directory: NON_GIT_ONE },
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["sessions/ses_g1", "sessions/ses_g1_slash"])
  })

  test("search: a query directory with a trailing slash matches the canonical session", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.search({
          query: "isolationfact",
          scope: "sessions",
          defaultSessionProject: { projectID: "global", directory: `${NON_GIT_ONE}/` },
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["sessions/ses_g1"])
  })

  test("dump: a session stored with a trailing slash matches its canonical directory", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        yield* db
          .insert(SessionTable)
          .values([
            { id: "ses_g2_slash", project_id: "global", slug: "g2s", directory: `${NON_GIT_TWO}/`, title: "g2s", version: "test" },
          ])
          .run()
          .pipe(Effect.orDie)
        yield* db
          .insert(MemoryFtsTable)
          .values([
            {
              path: "/synthetic/slash-two.md",
              scope: "sessions",
              scope_id: "ses_g2_slash",
              type: "free",
              body: "isolationfact trailing slash two",
              body_idx: "isolationfact trailing slash two",
              fingerprint: "fp-slash-two",
              last_indexed_at: 100,
            },
          ])
          .run()
          .pipe(Effect.orDie)
        return yield* memory.dump({
          scope: "sessions",
          defaultSessionProject: { projectID: "global", directory: NON_GIT_TWO },
        })
      }),
    )
    expect(seen(result.nodes)).toEqual(["sessions/ses_g2", "sessions/ses_g2_slash"])
  })
})
