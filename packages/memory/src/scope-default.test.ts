// @ts-nocheck
// An unscoped memory search is current-project plus global, never
// another project. This file is the two-session recall harness from the
// experiment, reduced to the service calls the tools make (no model turn).
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Service as MemoryService, layer as memoryLayer } from "./service"
import { memoryLockDeps } from "./test-deps"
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

async function withMemoryService<A>(fn: (memory: MemoryService.Interface) => Effect.Effect<A, any, any>): Promise<A> {
  const dbLayer = Database.layerFromPath(":memory:") as Layer.Layer<Database.Service, never, never>
  const configLayer = makeConfigLayer()
  const memProvided = (memoryLayer as Layer.Layer<MemoryService, never, never>).pipe(
    Layer.provide(dbLayer),
    Layer.provide(configLayer),
    Layer.provide(memoryLockDeps),
  )
  const combined = Layer.merge(memProvided, dbLayer)
  const program = Effect.gen(function* () {
    const memory = yield* MemoryService
    return yield* fn(memory)
  }).pipe(Effect.provide(combined), Effect.scoped)
  return Effect.runPromise(program)
}

const PROJECT_A = "project-a-key"
const PROJECT_B = "project-b-key"

const seed = (memory: MemoryService.Interface) =>
  Effect.gen(function* () {
    yield* memory.add({ scope: "global", type: "free", body: "bluefalcon global preference" })
    yield* memory.add({ scope: "projects", scope_id: PROJECT_A, type: "free", body: "bluefalcon project a" })
    yield* memory.add({ scope: "projects", scope_id: PROJECT_B, type: "free", body: "bluefalcon project b" })
  })

describe("memory search default scope", () => {
  test("unscoped search covers the current project and global only", async () => {
    const rows = await withMemoryService((memory) =>
      Effect.gen(function* () {
        yield* seed(memory)
        return yield* memory.search({ query: "bluefalcon", defaultProjectId: PROJECT_A })
      }),
    )
    const seen = rows.map((r) => `${r.scope}/${r.scope_id}`)
    expect(seen).toContain("global/")
    expect(seen).toContain(`projects/${PROJECT_A}`)
    expect(seen).not.toContain(`projects/${PROJECT_B}`)
  })

  test("cross-project leak: project B search cannot read project A", async () => {
    const rows = await withMemoryService((memory) =>
      Effect.gen(function* () {
        yield* seed(memory)
        return yield* memory.search({ query: "bluefalcon", defaultProjectId: PROJECT_B })
      }),
    )
    const seen = rows.map((r) => `${r.scope}/${r.scope_id}`)
    expect(seen).toContain(`projects/${PROJECT_B}`)
    expect(seen).not.toContain(`projects/${PROJECT_A}`)
  })

  test("explicit scope=projects without a scope_id uses the current project", async () => {
    const rows = await withMemoryService((memory) =>
      Effect.gen(function* () {
        yield* seed(memory)
        return yield* memory.search({ query: "bluefalcon", scope: "projects", defaultProjectId: PROJECT_A })
      }),
    )
    const seen = rows.map((r) => `${r.scope}/${r.scope_id}`)
    expect(seen).toContain(`projects/${PROJECT_A}`)
    expect(seen).not.toContain(`projects/${PROJECT_B}`)
    expect(seen.every((s) => s.startsWith("projects/"))).toBe(true)
  })

  test("an explicit scope_id still reaches another project", async () => {
    const rows = await withMemoryService((memory) =>
      Effect.gen(function* () {
        yield* seed(memory)
        return yield* memory.search({
          query: "bluefalcon",
          scope: "projects",
          scope_id: PROJECT_B,
          defaultProjectId: PROJECT_A,
        })
      }),
    )
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((r) => r.scope === "projects" && r.scope_id === PROJECT_B)).toBe(true)
  })
})

describe("two-session recall harness", () => {
  test("session A writes, session B gets the answer and the scope", async () => {
    const output = await withMemoryService((memory) =>
      Effect.gen(function* () {
        // Session A: durable fact, written in the current project.
        yield* memory.add({
          scope: "projects",
          scope_id: PROJECT_A,
          type: "free",
          body: "The staging release codename is BLUE-FALCON.",
        })
        // Session B: a fresh session in the same project, unscoped search.
        const hits = yield* memory.search({ query: "BLUE-FALCON", defaultProjectId: PROJECT_A })
        // Session B in another project must not see it.
        const foreign = yield* memory.search({ query: "BLUE-FALCON", defaultProjectId: PROJECT_B })
        return { hits, foreign }
      }),
    )
    expect(output.hits.length).toBeGreaterThan(0)
    expect(output.hits[0]!.snippet.replace(/<<|>>/g, "")).toContain("BLUE-FALCON")
    expect(output.hits[0]!.scope).toBe("projects")
    expect(output.hits[0]!.scope_id).toBe(PROJECT_A)
    expect(output.foreign).toEqual([])
  })
})
