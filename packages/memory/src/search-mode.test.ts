import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import * as MemoryModule from "./service"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { Service as EmbeddingService } from "./embedding/service"
import { Service as VectorStoreService, createTestStore } from "./embedding/vector-store"
const lockLayer = AppNodeBuilder.build(LayerNode.group([FSUtil.node, EffectFlock.node]))

const Memory = { Service: MemoryModule.Service, layer: MemoryModule.layer }

function makeConfigLayer(memoryOverrides: Record<string, unknown> = {}) {
  return Layer.succeed(Config.Service, {
    get: () => Effect.succeed({ memory: memoryOverrides } as never),
    getGlobal: () => Effect.succeed({} as never),
    getConsoleState: () => Effect.succeed({ consoleManagedProviders: [], activeOrgName: undefined, switchableOrgCount: 0 } as never),
    update: () => Effect.succeed(undefined as never),
    updateGlobal: () => Effect.succeed({} as never),
    invalidate: () => Effect.succeed(undefined as never),
    directories: () => Effect.succeed([] as never),
    waitForDependencies: () => Effect.succeed(undefined as never),
  } as never)
}

describe("memory search mode", () => {
  test("reports bm25 when the vector lane is off", async () => {
    const dbLayer = Database.layerFromPath(":memory:")
    const configLayer = makeConfigLayer({})
    const deps = Layer.mergeAll(dbLayer, configLayer, lockLayer)
    const all = Layer.merge(Memory.layer.pipe(Layer.provide(deps)), deps)

    const result = (await Effect.gen(function* () {
      const mem = yield* Memory.Service
      yield* (mem as unknown as { add: (i: unknown) => Effect.Effect<{ id: number }> }).add({
        scope: "global",
        type: "concept",
        body: "bm25-mode unique-token-4f2a",
      })
      const outcome = yield* mem.searchWithMode({ query: "bm25-mode unique-token-4f2a" })
      const hits = yield* mem.search({ query: "bm25-mode unique-token-4f2a" })
      return { outcome, hits }
    }).pipe(Effect.provide(all), Effect.scoped, Effect.runPromise)) as unknown as {
      outcome: { mode: string; hits: unknown[] }
      hits: unknown[]
    }

    expect(result.outcome.mode).toBe("bm25")
    expect(result.outcome.hits.length).toBeGreaterThan(0)
    expect(result.hits.length).toBe(result.outcome.hits.length)
  })

  test("reports hybrid when the vector lane produced hits", async () => {
    const dbLayer = Database.layerFromPath(":memory:")
    const configLayer = makeConfigLayer({ embedding: true })
    const store = createTestStore()
    const embeddingLayer = Layer.succeed(EmbeddingService, {
      available: Effect.succeed(true),
      state: Effect.succeed("ready" as never),
      model: Effect.succeed("test" as never),
      embed: () => Effect.succeed(new Float32Array([1, 0, 0])),
      embedBatch: (texts: string[]) => Effect.succeed(texts.map(() => new Float32Array([1, 0, 0]))),
    } as never)
    const deps = Layer.mergeAll(dbLayer, configLayer, embeddingLayer, Layer.succeed(VectorStoreService, store), lockLayer)
    const all = Layer.merge(Memory.layer.pipe(Layer.provide(deps)), deps)

    const result = await Effect.gen(function* () {
      const mem = yield* Memory.Service
      yield* (mem as unknown as { add: (i: unknown) => Effect.Effect<{ id: number }> }).add({
        scope: "global",
        type: "concept",
        body: "hybrid-mode unique-token-91bc",
      })
      return { size: store.size(), outcome: yield* mem.searchWithMode({ query: "hybrid-mode unique-token-91bc" }) }
    }).pipe(Effect.provide(all), Effect.scoped, Effect.runPromise) as unknown as {
      size: number
      outcome: { mode: string; hits: unknown[] }
    }

    expect(result.size).toBeGreaterThan(0)
    expect(result.outcome.mode).toBe("hybrid")
    expect(result.outcome.hits.length).toBeGreaterThan(0)
  })

  const flagRun = async (query: string) => {
    const dbLayer = Database.layerFromPath(":memory:")
    const configLayer = makeConfigLayer({ embedding: true })
    const store = createTestStore()
    // stored note vector (1,0,0); the two queries embed at cosine 0.6 to it; any other note is orthogonal
    const queries = ["quartz gravel marmalade", "advisor timeout retry queue"]
    const vec = (t: string) =>
      t.includes("stored-note") ? new Float32Array([1, 0, 0]) : queries.includes(t) ? new Float32Array([0.6, 0.8, 0]) : new Float32Array([0, 0, 1])
    const embeddingLayer = Layer.succeed(EmbeddingService, {
      available: Effect.succeed(true),
      state: Effect.succeed("ready" as never),
      model: Effect.succeed("test" as never),
      embed: (t: string) => Effect.succeed(vec(t)),
      embedBatch: (texts: string[]) => Effect.succeed(texts.map(vec)),
    } as never)
    const deps = Layer.mergeAll(dbLayer, configLayer, embeddingLayer, Layer.succeed(VectorStoreService, store), lockLayer)
    const all = Layer.merge(Memory.layer.pipe(Layer.provide(deps)), deps)
    return (await Effect.gen(function* () {
      const mem = yield* Memory.Service
      yield* (mem as unknown as { add: (i: unknown) => Effect.Effect<{ id: number }> }).add({
        scope: "global",
        type: "concept",
        body: "stored-note about the advisor timeout retry queue",
      })
      return yield* mem.searchWithMode({ query })
    }).pipe(Effect.provide(all), Effect.scoped, Effect.runPromise)) as unknown as { mode: string; hits: unknown[]; lowConfidence?: boolean }
  }

  test("flags weak matches: low cosine and no lexical overlap, hits are kept", async () => {
    const outcome = await flagRun("quartz gravel marmalade")
    expect(outcome.hits.length).toBeGreaterThan(0)
    expect(outcome.lowConfidence).toBe(true)
  })

  test("no flag when the query words are in the best lexical hit", async () => {
    const outcome = await flagRun("advisor timeout retry queue")
    expect(outcome.hits.length).toBeGreaterThan(0)
    expect(outcome.lowConfidence).toBeUndefined()
  })

  // Notes of another project crowd the global vector index; the flag must only see the searched scope.
  const scopedFlag = async (noteVec: Float32Array, others: number) => {
    const query = "quartz gravel marmalade advisor"
    // Earlier cases leave global notes on disk that reconcile indexes here; they are kept orthogonal.
    const vec = (t: string) =>
      t === query || t.includes("unrelated record")
        ? new Float32Array([1, 0, 0])
        : t.includes("own-note")
          ? noteVec
          : new Float32Array([0, 0, 1])
    const embeddingLayer = Layer.succeed(EmbeddingService, {
      available: Effect.succeed(true),
      state: Effect.succeed("ready" as never),
      model: Effect.succeed("test" as never),
      embed: (t: string) => Effect.succeed(vec(t)),
      embedBatch: (texts: string[]) => Effect.succeed(texts.map(vec)),
    } as never)
    const deps = Layer.mergeAll(
      Database.layerFromPath(":memory:"),
      makeConfigLayer({ embedding: true }),
      embeddingLayer,
      Layer.succeed(VectorStoreService, createTestStore()),
      lockLayer,
    )
    const all = Layer.merge(Memory.layer.pipe(Layer.provide(deps)), deps)
    return (await Effect.gen(function* () {
      const mem = yield* Memory.Service
      const add = (mem as unknown as { add: (i: unknown) => Effect.Effect<{ id: number }> }).add
      yield* add({ scope: "projects", scope_id: "own", type: "concept", body: "own-note about the advisor" })
      const input = { query, defaultProjectId: "own", limit: 2 }
      const alone = yield* mem.searchWithMode(input)
      for (let i = 0; i < others; i++)
        yield* add({ scope: "projects", scope_id: "other", type: "concept", body: `unrelated record ${i} lorem` })
      return { alone, crowded: yield* mem.searchWithMode(input) }
    }).pipe(Effect.provide(all), Effect.scoped, Effect.runPromise)) as unknown as Record<
      "alone" | "crowded",
      { hits: unknown[]; lowConfidence?: boolean }
    >
  }

  test("another project's closer vectors do not clear the low-confidence flag", async () => {
    const { alone, crowded } = await scopedFlag(new Float32Array([0.6, 0.8, 0]), 12)
    expect(alone.lowConfidence).toBe(true)
    expect(crowded.hits.length).toBeGreaterThan(0)
    expect(crowded.lowConfidence).toBe(true)
  })

  test("a close note in scope stays unflagged when another project crowds it out of the top vectors", async () => {
    const { alone, crowded } = await scopedFlag(new Float32Array([0.9, 0.43589, 0]), 12)
    expect(alone.lowConfidence).toBeUndefined()
    expect(crowded.lowConfidence).toBeUndefined()
  })
})
