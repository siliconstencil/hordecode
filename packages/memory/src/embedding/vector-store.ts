import { Context, Effect, Layer } from "effect"
import { makeGlobalNode } from "@opencode-ai/core/effect/app-node"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { Log } from "@opencode-ai/core/util"
import { MemoryFtsTable } from "../fts.sql"

const log = Log.create({ service: "memory.vectorstore" })

export interface Interface {
  readonly load: () => Effect.Effect<void>
  // Syncs the cache with vectors other processes added, filled, replaced or deleted; returns how many entries changed.
  readonly refresh: () => Effect.Effect<number>
  // `allow` restricts scoring to those ids before the top-K cut.
  readonly search: (queryVec: Float32Array, topK: number, allow?: ReadonlySet<string>) => Array<{ id: string; score: number }>
  readonly size: () => number
  readonly upsert: (id: string, vector: Float32Array) => void
  readonly invalidate: (id: string) => void
}

export class Service extends Context.Service<Service, Interface>()("@opencode/MemoryVectorStore") {}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0
  let normA = 0
  let normB = 0
  // Hordecode-own: vectors of different length come from different models or a cut
  // blob; comparing the common prefix gave a plausible but meaningless score. NaN is dropped by scoreAll.
  if (a.length === 0 || b.length === 0) return 0
  if (a.length !== b.length) return NaN
  const len = a.length
  for (let i = 0; i < len; i++) {
    dot += a[i]! * b[i]!
    normA += a[i]! * a[i]!
    normB += b[i]! * b[i]!
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}

// Hordecode-own: MiMo 0.1.12 has no vector cache. A NaN/Infinity component makes
// every cosine against it NaN, and a NaN comparator makes Array.sort order inconsistent
// for unrelated queries, so such vectors are treated as missing.
export function isFiniteVector(vec: Float32Array): boolean {
  for (let i = 0; i < vec.length; i++) if (!Number.isFinite(vec[i]!)) return false
  return true
}

export function decodeEmbedding(buf: Buffer): Float32Array {
  if (buf.byteLength % 4 !== 0) return new Float32Array(0)
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
}

export function encodeEmbedding(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer as ArrayBuffer, vec.byteOffset, vec.byteLength)
}

// Hordecode-own: a non-finite score (NaN from a poisoned vector) is dropped here so it cannot reach the sort.
function scoreAll(cache: Map<string, Float32Array>, queryVec: Float32Array, topK: number, allow?: ReadonlySet<string>) {
  const scored: Array<{ id: string; score: number }> = []
  for (const [id, vec] of cache.entries()) {
    if (allow && !allow.has(id)) continue
    const score = cosine(queryVec, vec)
    if (Number.isFinite(score)) scored.push({ id, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, topK)
}

export function createTestStore(initial?: Map<string, Float32Array>): Interface & { cache: Map<string, Float32Array> } {
  const cache = initial ? new Map(initial) : new Map<string, Float32Array>()
  return {
    cache,
    load: () => Effect.void,
    refresh: () => Effect.succeed(0),
    search: (queryVec: Float32Array, topK: number, allow?: ReadonlySet<string>) =>
      scoreAll(cache, queryVec, topK, allow),
    size: () => cache.size,
    upsert: (id: string, vector: Float32Array) => {
      cache.set(id, vector)
    },
    invalidate: (id: string) => {
      cache.delete(id)
    },
  }
}

export const layer: Layer.Layer<Service, never, Database.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const database = yield* Database.Service
    const cache = new Map<string, Float32Array>()

    // Hordecode-own: another process adds, fills, replaces or deletes vectors this cache never sees.
    // SQLite `PRAGMA data_version` changes only when another connection commits, so an idle
    // check is one pragma read; on a change the cache is diffed against the table.
    let dataVersion = -1

    const readVersion = database.db
      .get<{ data_version: number }>(sql`PRAGMA data_version`)
      .pipe(Effect.map((r) => Number(r?.data_version ?? -1)), Effect.catch(() => Effect.succeed(-1)))

    const put = (id: number, buf: Buffer | null) => {
      if (!buf) return false
      const vec = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
      if (!isFiniteVector(vec)) {
        cache.delete(String(id))
        return false
      }
      cache.set(String(id), vec)
      return true
    }

    const load = Effect.fn("MemoryVectorStore.load")(function* () {
      log.debug("load start")
      dataVersion = yield* readVersion
      const rows = yield* database.db
        .select({ id: MemoryFtsTable.id, embedding: MemoryFtsTable.embedding })
        .from(MemoryFtsTable)
        .where(sql`${MemoryFtsTable.embedding} IS NOT NULL AND ${MemoryFtsTable.embedding_stale} = 0`)
        .all()
        .pipe(Effect.orDie)
      log.debug("load complete", { rows: rows.length })
      for (const row of rows) put(row.id, row.embedding)
    })

    yield* load()

    const sameBytes = (vec: Float32Array, buf: Buffer) =>
      vec.byteLength === buf.byteLength &&
      Buffer.from(vec.buffer as ArrayBuffer, vec.byteOffset, vec.byteLength).equals(buf)

    // Returns how many cached vectors were added, replaced or dropped.
    const refresh = Effect.fn("MemoryVectorStore.refresh")(function* () {
      const version = yield* readVersion
      if (version === dataVersion) return 0
      dataVersion = version
      const rows = yield* database.db
        .select({ id: MemoryFtsTable.id, embedding: MemoryFtsTable.embedding, stale: MemoryFtsTable.embedding_stale })
        .from(MemoryFtsTable)
        .all()
        .pipe(Effect.orDie)
      const live = new Set<string>()
      let changed = 0
      for (const row of rows) {
        if (row.stale !== 0 || !row.embedding) continue
        const key = String(row.id)
        const cached = cache.get(key)
        if (cached && sameBytes(cached, row.embedding)) {
          live.add(key)
          continue
        }
        if (put(row.id, row.embedding)) {
          live.add(key)
          changed++
        }
      }
      for (const key of [...cache.keys()]) {
        if (!live.has(key)) {
          cache.delete(key)
          changed++
        }
      }
      if (changed > 0) log.debug("refresh", { changed })
      return changed
    })

    const search = (queryVec: Float32Array, topK: number, allow?: ReadonlySet<string>) =>
      scoreAll(cache, queryVec, topK, allow)

    const size = () => cache.size

    const upsert = (id: string, vector: Float32Array) => {
      if (isFiniteVector(vector)) cache.set(id, vector)
      else cache.delete(id)
    }

    const invalidate = (id: string) => {
      cache.delete(id)
    }

    return Service.of({ load, refresh, search, size, upsert, invalidate })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
