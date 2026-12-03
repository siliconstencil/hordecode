import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { randomUUID } from "crypto"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { MemoryFtsTable } from "./fts.sql"
import {
  BACKFILL_MAX_PER_PASS,
  backfillContinuationFiber,
  backfillEmbeddings,
  interruptBackfillContinuation,
} from "./reconcile"
import { Service as EmbeddingService } from "./embedding/service"
import { Service as VectorStoreService, createTestStore, encodeEmbedding } from "./embedding/vector-store"

// Deterministic stand-in for the on-device model: one-hot by keyword.
function vectorFor(text: string) {
  const v = new Float32Array(4)
  v[text.includes("alpha") ? 0 : text.includes("beta") ? 1 : 2] = 1
  return v
}

function fakeEmbedding() {
  const state = { ready: false, batchCalls: 0 }
  const impl = {
    available: Effect.sync(() => state.ready),
    state: Effect.sync(() => (state.ready ? "ready" : "loading")),
    model: Effect.succeed("fake-embedder"),
    embed: (text: string) => Effect.sync(() => (state.ready ? vectorFor(text) : new Float32Array(0))),
    embedBatch: (texts: string[]) =>
      Effect.sync(() => {
        state.batchCalls++
        return texts.map((t) => (state.ready ? vectorFor(t) : new Float32Array(0)))
      }),
  }
  return { state, impl, layer: Layer.succeed(EmbeddingService, impl as never) }
}

function withDb<A>(
  fn: (ctx: { db: any; emb: ReturnType<typeof fakeEmbedding>; store: ReturnType<typeof createTestStore> }) => Effect.Effect<A, any, any>,
): Promise<A> {
  const emb = fakeEmbedding()
  const store = createTestStore()
  const dbLayer = Database.layerFromPath(":memory:")
  const deps = Layer.mergeAll(dbLayer, emb.layer, Layer.succeed(VectorStoreService, store))
  const program = Effect.gen(function* () {
    const database = yield* Database.Service
    return yield* fn({ db: database.db, emb, store })
  }).pipe(Effect.provide(deps), Effect.scoped)
  return Effect.runPromise(program as Effect.Effect<A, never, never>)
}

function seed(db: any, stale: number, nullable: number) {
  return Effect.gen(function* () {
    const tag = randomUUID()
    const zero = encodeEmbedding(new Float32Array(4).fill(0.001))
    for (let i = 0; i < stale; i++) {
      yield* db
        .insert(MemoryFtsTable)
        .values({
          path: `/virtual/${tag}-stale-${i}.md`,
          scope: "global",
          scope_id: "",
          type: "concept",
          body: `alpha stale ${i}`,
          fingerprint: `${tag}-stale-${i}`,
          last_indexed_at: i + 1,
          embedding: zero,
          embedding_stale: 1,
        })
        .run()
    }
    for (let i = 0; i < nullable; i++) {
      yield* db
        .insert(MemoryFtsTable)
        .values({
          path: `/virtual/${tag}-null-${i}.md`,
          scope: "global",
          scope_id: "",
          type: "concept",
          body: `alpha null ${i}`,
          fingerprint: `${tag}-null-${i}`,
          last_indexed_at: 1000 + i,
        })
        .run()
    }
  })
}

const count = (db: any, where: string) =>
  Effect.map(db.all(sql.raw(`SELECT COUNT(*) c FROM memory_fts WHERE ${where}`)), (r: any[]) => Number(r[0].c))

afterEach(async () => {
  await Effect.runPromise(interruptBackfillContinuation())
})

describe("backfill continuation", () => {
  test("a cold call schedules a continuation that drains both queues once the model is ready", async () => {
    await withDb(({ db, emb, store }) =>
      Effect.gen(function* () {
        yield* seed(db, 3, 4)
        const deps = { embedding: emb.impl as never, vectorStore: store }

        expect(yield* backfillEmbeddings(db, deps)).toBe(0)
        expect(backfillContinuationFiber()).not.toBeNull()

        emb.state.ready = true
        const deadline = Date.now() + 5000
        while (backfillContinuationFiber() !== null) {
          if (Date.now() > deadline) throw new Error("continuation did not finish")
          yield* Effect.sleep(25)
        }

        expect(yield* count(db, "embedding_stale = 1")).toBe(0)
        expect(yield* count(db, "embedding IS NULL")).toBe(0)
        expect(emb.state.batchCalls).toBeGreaterThan(0)
      }),
    )
  })

  test("a warm pass drains NULL rows while stale rows remain", async () => {
    await withDb(({ db, emb, store }) =>
      Effect.gen(function* () {
        emb.state.ready = true
        yield* seed(db, 40, 40)
        const deps = { embedding: emb.impl as never, vectorStore: store }

        expect(yield* backfillEmbeddings(db, deps)).toBe(BACKFILL_MAX_PER_PASS)
        const stale = yield* count(db, "embedding_stale = 1")
        const nullable = yield* count(db, "embedding IS NULL")
        expect(nullable).toBeLessThan(40)
        expect(stale).toBeGreaterThan(0)
      }),
    )
  })

  test("only one continuation is in flight per process", async () => {
    await withDb(({ db, emb, store }) =>
      Effect.gen(function* () {
        yield* seed(db, 2, 2)
        const deps = { embedding: emb.impl as never, vectorStore: store }

        yield* backfillEmbeddings(db, deps)
        const first = backfillContinuationFiber()
        expect(first).not.toBeNull()

        yield* backfillEmbeddings(db, deps)
        yield* backfillEmbeddings(db, deps)
        expect(backfillContinuationFiber()?.id).toBe(first!.id)
      }),
    )
  })

  test("a cold call with an empty backlog does not park a continuation", async () => {
    await withDb(({ db, emb, store }) =>
      Effect.gen(function* () {
        const deps = { embedding: emb.impl as never, vectorStore: store }
        expect(yield* backfillEmbeddings(db, deps)).toBe(0)
        expect(backfillContinuationFiber()).toBeNull()
      }),
    )
  })

  test("interrupting the continuation stops it cleanly and a later cold call starts a new one", async () => {
    await withDb(({ db, emb, store }) =>
      Effect.gen(function* () {
        yield* seed(db, 5, 5)
        const deps = { embedding: emb.impl as never, vectorStore: store }

        yield* backfillEmbeddings(db, deps)
        const first = backfillContinuationFiber()
        expect(first).not.toBeNull()

        yield* interruptBackfillContinuation()
        expect(backfillContinuationFiber()).toBeNull()
        expect(yield* count(db, "embedding IS NULL")).toBe(5)
        expect(yield* count(db, "embedding_stale = 1")).toBe(5)

        yield* backfillEmbeddings(db, deps)
        const next = backfillContinuationFiber()
        expect(next).not.toBeNull()
        expect(next!.id).not.toBe(first!.id)
      }),
    )
  })
})
