// @ts-nocheck
// Scope=episodic without a scope_id returns the current project's
// session episodes plus rows whose scope_id is not a session id at all (legacy
// free-text or empty thread ids). Another project's session rows stay hidden.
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
const DIR_A = "/repo/a"
const DIR_B = "/repo/b"

const PROJECT_A = { projectID: GIT_A, directory: DIR_A }

const EPISODIC = [
  ["ses_a1", "episodicfact current project session"],
  ["ses_b1", "episodicfact other project session"],
  ["", "episodicfact empty legacy thread"],
  ["free-text-thread", "episodicfact free text legacy thread"],
] as const

const seed = (db: DatabaseInterface["db"]) =>
  Effect.gen(function* () {
    yield* db
      .insert(ProjectTable)
      .values([
        { id: GIT_A, worktree: DIR_A, sandboxes: [] },
        { id: GIT_B, worktree: DIR_B, sandboxes: [] },
      ])
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionTable)
      .values([
        { id: "ses_a1", project_id: GIT_A, slug: "a1", directory: DIR_A, title: "a1", version: "test" },
        { id: "ses_b1", project_id: GIT_B, slug: "b1", directory: DIR_B, title: "b1", version: "test" },
      ])
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(MemoryFtsTable)
      .values(
        EPISODIC.map(([scope_id, body], index) => ({
          path: `/synthetic/episodic-${index}.md`,
          scope: "episodic",
          scope_id,
          type: "episodic",
          body,
          body_idx: body,
          fingerprint: `fp-episodic-${index}`,
          last_indexed_at: index + 1,
        })),
      )
      .run()
      .pipe(Effect.orDie)
  })

const seen = (rows: Array<{ scope: string; scope_id: string }>) =>
  rows.map((row) => `${row.scope}/${row.scope_id}`).sort()

describe("memory search scope=episodic default", () => {
  test("returns current-project episodes and non-session ids, not another project's", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.search({
          query: "episodicfact",
          scope: "episodic",
          defaultSessionProject: PROJECT_A,
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["episodic/", "episodic/free-text-thread", "episodic/ses_a1"])
  })

  test("an explicit scope_id still reaches another project's session", async () => {
    const rows = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.search({
          query: "episodicfact",
          scope: "episodic",
          scope_id: "ses_b1",
          defaultSessionProject: PROJECT_A,
          reconcileOnSearch: false,
        })
      }),
    )
    expect(seen(rows)).toEqual(["episodic/ses_b1"])
  })
})

describe("memory dump scope=episodic default", () => {
  test("applies the same project filter", async () => {
    const result = await withMemoryService((memory, db) =>
      Effect.gen(function* () {
        yield* seed(db)
        return yield* memory.dump({ scope: "episodic", defaultSessionProject: PROJECT_A })
      }),
    )
    expect(seen(result.nodes)).toEqual(["episodic/", "episodic/free-text-thread", "episodic/ses_a1"])
  })
})
