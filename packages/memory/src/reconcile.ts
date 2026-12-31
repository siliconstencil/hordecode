import * as fs from "fs/promises"
import path from "path"
import { Cause, Duration, Effect, Fiber } from "effect"
import { eq, sql } from "drizzle-orm"
import { MemoryFtsTable } from "./fts.sql"
import { parsePath, parseCcPath, parseCcFrontmatterType, type MemoryLocator } from "./paths"
import { Database } from "@opencode-ai/core/database/database"
import { Log } from "@opencode-ai/core/util"
import { buildSearchIndexText } from "@opencode-ai/core/util/search-text"
import { activeEmbeddingModel, type Interface as EmbeddingInterface } from "./embedding/service"
import type { Interface as VectorStoreInterface } from "./embedding/vector-store"
import { extractEntities } from "./entities"

type DrizzleDb = Database.Interface["db"]

type ReconcileDeps = {
  embedding?: EmbeddingInterface
  vectorStore?: VectorStoreInterface
}

export function walkMemoryDir(root: string): Promise<string[]> {
  const out: string[] = []
  const archiveRoot = path.join(root, ".archive")
  async function recurse(dir: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [] as import("fs").Dirent[]
      throw e
    })
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        // The memory root's .archive is a recovery artifact, not live memory.
        // Walking it makes reconcile log one "path outside memory layout" per
        // file on every pass. Only the root directory is skipped: a nested
        // .archive can be a user-supplied memory_add type path and stays live.
        if (full === archiveRoot) continue
        await recurse(full)
      } else if (entry.isFile() && /\.md$/i.test(full)) out.push(full)
    }
  }
  return recurse(root).then(() => out)
}

export function walkCcRoot(base: string): Promise<string[]> {
  const out: string[] = []
  async function recurse() {
    const slugs = await fs.readdir(base, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return [] as import("fs").Dirent[]
      throw e
    })
    for (const entry of slugs) {
      if (!entry.isDirectory()) continue
      const memoryDir = path.join(base, entry.name, "memory")
      const exists = await fs.stat(memoryDir).then(() => true).catch(() => false)
      if (!exists) continue
      const files = await walkMemoryDir(memoryDir)
      for (const f of files) out.push(f)
    }
  }
  return recurse().then(() => out)
}

export type Pending = {
  absPath: string
  loc: MemoryLocator
  bodyType: "hordecode" | "cc"
  body: string
  fingerprint: string
  finalType: string
}

export function alignVectors(pending: Pick<Pending, "absPath">[], vecs: Float32Array[]): Map<string, Float32Array> {
  const out = new Map<string, Float32Array>()
  for (let i = 0; i < pending.length && i < vecs.length; i++) {
    const v = vecs[i]
    if (v && v.length > 0) out.set(pending[i]!.absPath, v)
  }
  return out
}

// Rows indexed while no embedding provider was ready keep a NULL embedding; reconcile skips an
// unchanged file, so they are embedded here instead. A re-index without a provider keeps the old
// blob and sets embedding_stale instead of dropping it. Stale and NULL batches alternate so neither
// queue starves the other. The synchronous pass is bounded by time and by a hard row cap so a search
// or index pass never waits on the whole backlog. When the provider is still loading, one detached
// continuation per process waits for readiness and then drains both queues under its own caps.
export const BACKFILL_BATCH = 16
export const BACKFILL_MAX_PER_PASS = 64
export const BACKFILL_TIME_BUDGET_MS = 1500
export const CONTINUATION_WAIT_CAP_MS = 60_000
export const CONTINUATION_MAX_ROWS = 4_096
export const CONTINUATION_MAX_WALL_MS = 120_000
const CONTINUATION_POLL_MS = 250

type BackfillRow = { id: number; body: string }
type QueueKind = "stale" | "null"
type ReadyDeps = { embedding: EmbeddingInterface; vectorStore: VectorStoreInterface }

const log = Log.create({ service: "memory.embedding" })

const selectQueue = (db: DrizzleDb, kind: QueueKind, limit: number) => {
  const where =
    kind === "stale"
      ? sql`${MemoryFtsTable.embedding_stale} = 1 AND ${MemoryFtsTable.body} <> ''`
      : sql`${MemoryFtsTable.embedding} IS NULL AND ${MemoryFtsTable.body} <> ''`
  return db
    .select({ id: MemoryFtsTable.id, body: MemoryFtsTable.body })
    .from(MemoryFtsTable)
    .where(where)
    .orderBy(MemoryFtsTable.id)
    .limit(limit)
    .all()
    .pipe(Effect.orDie)
}

// Try the preferred queue first, then the other; report which one served so the caller can
// alternate. An empty result means both queues are empty.
type NextBatch = { rows: BackfillRow[]; next: QueueKind }

const nextBatch = (db: DrizzleDb, first: QueueKind, limit: number): Effect.Effect<NextBatch, never, never> =>
  Effect.gen(function* () {
    const order: QueueKind[] = first === "stale" ? ["stale", "null"] : ["null", "stale"]
    for (const kind of order) {
      const rows = yield* selectQueue(db, kind, limit)
      if (rows.length > 0) return { rows, next: kind === "stale" ? "null" : "stale" }
    }
    return { rows: [] as BackfillRow[], next: first }
  })

// Hordecode-own: once per process and model, vectors written by another model (or before the model was
// recorded) are marked stale; the vector lane drops them at once and the backfill queues re-embed them.
let retaggedFor: string | null = null
const retagOtherModels = (db: DrizzleDb, deps: ReadyDeps) =>
  Effect.gen(function* () {
    const model = activeEmbeddingModel
    if (!model || retaggedFor === model) return
    retaggedFor = model
    const marked = yield* db
      .all<{ n: number }>(
        sql`SELECT count(*) AS n FROM memory_fts WHERE embedding IS NOT NULL AND embedding_stale = 0 AND (embedding_model IS NULL OR embedding_model <> ${model})`,
      )
      .pipe(Effect.orDie)
    if (!marked[0]?.n) return
    yield* db
      .run(
        sql`UPDATE memory_fts SET embedding_stale = 1 WHERE embedding IS NOT NULL AND embedding_stale = 0 AND (embedding_model IS NULL OR embedding_model <> ${model})`,
      )
      .pipe(Effect.orDie)
    yield* deps.vectorStore.refresh()
    // 3545 re-tagged rows drained 64 per search pass; hand them to the detached continuation (its own caps)
    // so semantic search is whole again within minutes after an upgrade or model change.
    log.info("vectors of another model marked for re-embedding", { rows: marked[0].n, model })
    scheduleBackfillContinuation(db, deps, WARM_HANDOFF_DELAY_MS)
  })

const embedRows = (db: DrizzleDb, deps: ReadyDeps, rows: BackfillRow[]) =>
  Effect.gen(function* () {
    const vecs = (yield* deps.embedding
      .embedBatch(rows.map((r) => r.body.slice(0, 8000)))
      .pipe(Effect.orElseSucceed(() => [] as Float32Array[]), Effect.orDie)) as Float32Array[]
    let progressed = 0
    for (let i = 0; i < rows.length; i++) {
      const vec = vecs[i]
      if (!vec || vec.length === 0) continue
      const blob = Buffer.from(vec.buffer as ArrayBuffer, vec.byteOffset, vec.byteLength)
      yield* db
        .update(MemoryFtsTable)
        .set({ embedding: blob as Buffer | null, embedding_stale: 0, embedding_model: activeEmbeddingModel })
        .where(eq(MemoryFtsTable.id, rows[i]!.id))
        .run()
        .pipe(Effect.orDie)
      deps.vectorStore.upsert(String(rows[i]!.id), vec)
      progressed++
    }
    return progressed
  })

let continuationFiber: Fiber.Fiber<number, never> | null = null

const drainContinuation = (db: DrizzleDb, deps: ReadyDeps) =>
  Effect.gen(function* () {
    // Poll state, never available(): available() kicks off the model load. The continuation only
    // exists after the synchronous pass already called available(), so it observes that kickoff and
    // never starts a load itself in a process that would not have loaded the model anyway.
    const waitStarted = Date.now()
    while (true) {
      const state = yield* deps.embedding.state.pipe(Effect.orDie)
      if (state === "ready") break
      if (state === "unavailable" || state === "disabled") return 0
      if (Date.now() - waitStarted >= CONTINUATION_WAIT_CAP_MS) return 0
      yield* Effect.sleep(Duration.millis(CONTINUATION_POLL_MS))
    }
    yield* retagOtherModels(db, deps)
    const started = Date.now()
    let embedded = 0
    let prefer: QueueKind = "stale"
    while (embedded < CONTINUATION_MAX_ROWS && Date.now() - started < CONTINUATION_MAX_WALL_MS) {
      const limit = Math.min(BACKFILL_BATCH, CONTINUATION_MAX_ROWS - embedded)
      const batch: NextBatch = yield* nextBatch(db, prefer, limit)
      if (batch.rows.length === 0) break
      prefer = batch.next
      const progressed = yield* embedRows(db, deps, batch.rows)
      if (progressed === 0) break
      embedded += progressed
      yield* Effect.yieldNow
    }
    return embedded
  })

// A warm-pass handoff starts after WARM_HANDOFF_DELAY_MS so it never competes with the search that scheduled it.
export const WARM_HANDOFF_DELAY_MS = 2_000
const scheduleBackfillContinuation = (db: DrizzleDb, deps: ReadyDeps, delayMs = 0) => {
  if (continuationFiber && continuationFiber.pollUnsafe() === undefined) return
  continuationFiber = Effect.runFork(
    Effect.sleep(Duration.millis(delayMs)).pipe(Effect.andThen(drainContinuation(db, deps))).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterrupts(cause)
          ? Effect.interrupt
          : Effect.sync(() => log.warn("backfill continuation failed", { error: Cause.pretty(cause) })).pipe(Effect.andThen(Effect.interrupt)),
      ),
    ),
  )
}

export function backfillContinuationFiber(): Fiber.Fiber<number, never> | null {
  if (!continuationFiber || continuationFiber.pollUnsafe() !== undefined) return null
  return continuationFiber
}

export function interruptBackfillContinuation(): Effect.Effect<void, never, never> {
  return Effect.suspend(() => {
    const fiber = continuationFiber
    if (!fiber) return Effect.void
    return Fiber.interrupt(fiber).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (continuationFiber === fiber) continuationFiber = null
        }),
      ),
    )
  })
}

// A cold pass has nothing to hand off when both queues are already empty, so skip the continuation
// entirely instead of parking a waiter for up to 60 s in a process with no backlog.
const hasBacklog = (db: DrizzleDb) =>
  Effect.gen(function* () {
    const rows = yield* db
      .all<{ e: number }>(sql`SELECT EXISTS(SELECT 1 FROM memory_fts WHERE (embedding_stale = 1 OR embedding IS NULL) AND body <> '') AS e`)
      .pipe(Effect.orDie)
    return Number(rows[0]?.e ?? 0) === 1
  })

export function backfillEmbeddings(db: DrizzleDb, deps: ReconcileDeps): Effect.Effect<number, never, never> {
  return Effect.gen(function* () {
    if (!deps.embedding || !deps.vectorStore) return 0
    const ready = { embedding: deps.embedding, vectorStore: deps.vectorStore }
    if (!(yield* deps.embedding.available.pipe(Effect.orDie))) {
      const state = yield* deps.embedding.state.pipe(Effect.orDie)
      if ((state === "loading" || state === "idle") && (yield* hasBacklog(db))) {
        scheduleBackfillContinuation(db, ready)
      }
      return 0
    }
    yield* retagOtherModels(db, ready)
    const started = Date.now()
    let embedded = 0
    let prefer: QueueKind = "stale"
    while (embedded < BACKFILL_MAX_PER_PASS) {
      if (embedded > 0 && Date.now() - started >= BACKFILL_TIME_BUDGET_MS) break
      const limit = Math.min(BACKFILL_BATCH, BACKFILL_MAX_PER_PASS - embedded)
      const batch: NextBatch = yield* nextBatch(db, prefer, limit)
      if (batch.rows.length === 0) break
      prefer = batch.next
      const progressed = yield* embedRows(db, ready, batch.rows)
      if (progressed === 0) break
      embedded += progressed
    }
    // A warm pass covers at most BACKFILL_MAX_PER_PASS rows, so a large backlog (upgrade, model change,
    // bulk import) waited for dozens of searches. Leftover work goes to the detached continuation (one per process).
    if (embedded > 0 && (yield* hasBacklog(db))) scheduleBackfillContinuation(db, ready, WARM_HANDOFF_DELAY_MS)
    return embedded
  })
}

// memory_gc removes index rows, not the markdown files behind them. Without a record of what it removed, the next
// reconcile pass sees an unindexed file and indexes it again, which undoes the dedup. A tombstone (path plus the
// file fingerprint at removal) keeps that file out of the index until its size or mtime changes.
export const ensureGcTombstones = (db: DrizzleDb) =>
  db
    .run(
      sql`CREATE TABLE IF NOT EXISTS memory_gc_tombstones (
        path TEXT PRIMARY KEY,
        fingerprint TEXT NOT NULL,
        removed_at INTEGER NOT NULL
      )`,
    )
    .pipe(Effect.orDie)

export const recordGcTombstones = (db: DrizzleDb, rows: ReadonlyArray<{ path: string; fingerprint: string }>) =>
  Effect.gen(function* () {
    if (rows.length === 0) return
    yield* ensureGcTombstones(db)
    const now = Date.now()
    for (const row of rows) {
      yield* db
        .run(
          sql`INSERT OR REPLACE INTO memory_gc_tombstones (path, fingerprint, removed_at) VALUES (${row.path}, ${row.fingerprint}, ${now})`,
        )
        .pipe(Effect.orDie)
    }
  })

export function reconcileMemory(
  roots: { hordecode: string; cc?: string },
  db: DrizzleDb,
  deps?: ReconcileDeps,
): Effect.Effect<{ indexed: number; pruned: number; backfilled: number }, never, never> {
  return Effect.gen(function* () {
    const hordecodeFiles = new Set<string>(
      yield* Effect.tryPromise({
        try: () => walkMemoryDir(roots.hordecode),
        catch: (e) => e,
      }).pipe(Effect.orDie),
    )
    const ccFiles = roots.cc
      ? new Set<string>(
          yield* Effect.tryPromise({
            try: () => walkCcRoot(roots.cc!),
            catch: (e) => e,
          }).pipe(Effect.orDie),
        )
      : new Set<string>()
    const diskPaths = new Set<string>([...hordecodeFiles, ...ccFiles])

    const rows = yield* db
      .select({ path: MemoryFtsTable.path, fingerprint: MemoryFtsTable.fingerprint })
      .from(MemoryFtsTable)
      .all()
      .pipe(Effect.orDie)

    const indexed = new Map<string, string>(rows.map((r) => [r.path, r.fingerprint]))

    yield* ensureGcTombstones(db)
    const tombstones = new Map<string, string>(
      (yield* db.all<{ path: string; fingerprint: string }>(sql`SELECT path, fingerprint FROM memory_gc_tombstones`).pipe(Effect.orDie)).map(
        (r) => [r.path, r.fingerprint],
      ),
    )
    // A tombstone for a file that is gone has nothing left to suppress.
    for (const p of tombstones.keys()) {
      if (diskPaths.has(p)) continue
      yield* db.run(sql`DELETE FROM memory_gc_tombstones WHERE path = ${p}`).pipe(Effect.orDie)
      tombstones.delete(p)
    }

    let pruned = 0
    for (const p of indexed.keys()) {
      if (!diskPaths.has(p)) {
        // The vector cache is keyed by row id, not by path (see reconcileMemory's upsert below).
        const gone = yield* db.select({ id: MemoryFtsTable.id }).from(MemoryFtsTable).where(eq(MemoryFtsTable.path, p)).get().pipe(Effect.orDie)
        yield* db.delete(MemoryFtsTable).where(eq(MemoryFtsTable.path, p)).run().pipe(Effect.orDie)
        if (gone) deps?.vectorStore?.invalidate(String(gone.id))
        pruned++
      }
    }

    const pending: Pending[] = []

    const collect = (files: Set<string>, bodyType: "hordecode" | "cc", parser: (p: string) => MemoryLocator | null) =>
      Effect.gen(function* () {
        for (const p of files) {
          const loc = parser(p)
          if (!loc) {
            console.warn("path outside memory layout, skipping", { path: p })
            continue
          }
          const stat = yield* Effect.tryPromise({
            try: () => fs.stat(p),
            catch: (e) => e as NodeJS.ErrnoException,
          }).pipe(
            Effect.catchIf(
              (e) => (e as NodeJS.ErrnoException).code === "ENOENT",
              () => Effect.succeed(null),
            ),
            Effect.orDie,
          )
          if (!stat) continue
          const fingerprint = `${stat.size}-${stat.mtimeMs}`
          if (indexed.get(p) === fingerprint) continue
          if (tombstones.get(p) === fingerprint) continue
          const body = yield* Effect.tryPromise(() => Bun.file(p).text()).pipe(Effect.orDie)
          const finalType = bodyType === "cc" ? (parseCcFrontmatterType(body) ?? "free") : loc.type
          pending.push({ absPath: p, loc, bodyType, body, fingerprint, finalType })
        }
      })

    yield* collect(hordecodeFiles, "hordecode", parsePath)
    yield* collect(ccFiles, "cc", parseCcPath)

    const backfilled = deps ? yield* backfillEmbeddings(db, deps) : 0

    if (pending.length === 0) return { indexed: 0, pruned, backfilled }

    let vectors: Map<string, Float32Array> = new Map()
    if (deps?.embedding) {
      const available = yield* deps.embedding.available.pipe(Effect.orDie)
      if (available) {
        const texts = pending.map((p) => p.body.slice(0, 8000))
        const vecs = (yield* deps.embedding.embedBatch(texts).pipe(Effect.orElseSucceed(() => [] as Float32Array[]), Effect.orDie)) as Float32Array[]
        vectors = alignVectors(pending, vecs)
      }
    }

    let indexedCount = 0
    for (const p of pending) {
      const vec = vectors.get(p.absPath)
      const blob = vec ? Buffer.from(vec.buffer as ArrayBuffer, vec.byteOffset, vec.byteLength) : null
      yield* db
        .insert(MemoryFtsTable)
        .values({
          path: p.absPath,
          scope: p.loc.scope,
          scope_id: p.loc.scope_id,
          type: p.finalType,
          body: p.body,
          body_idx: buildSearchIndexText(p.body),
          fingerprint: p.fingerprint,
          last_indexed_at: Date.now(),
          embedding: blob as Buffer | null,
          embedding_stale: 0,
          embedding_model: blob ? activeEmbeddingModel : null,
        })
        .onConflictDoUpdate({
          target: MemoryFtsTable.path,
          set: {
            // `type` deliberately excluded from the conflict-update set. Rows written directly by
            // memory.add()/saveSession() store a content-hash fingerprint (sha256(body)), which never
            // equals this function's disk-derived `${size}-${mtimeMs}` fingerprint format -- so on the
            // very first reconcile pass after such a write, this branch always fires once even though
            // nothing changed. detectType(key) only recognizes a small fixed set of filename patterns
            // (memory/checkpoint/progress/notes) and falls back to "free" for everything else, which
            // silently clobbered the caller's real `type` (e.g. "concept", "decision") on that first
            // pass. Re-detecting type only for genuinely NEW rows (the `values()` above) is correct;
            // an existing row's type should not flip out from under a caller who explicitly set it.
            scope: p.loc.scope,
            scope_id: p.loc.scope_id,
            body: p.body,
            body_idx: buildSearchIndexText(p.body),
            fingerprint: p.fingerprint,
            last_indexed_at: Date.now(),
            ...(vec
              ? { embedding: blob as Buffer, embedding_stale: 0, embedding_model: activeEmbeddingModel }
              : {
                  // Keep the previous blob: a provider that is not ready no longer destroys the vector.
                  // The row is marked stale so the vector lane skips it until a later pass re-embeds it.
                  embedding_stale: sql`CASE WHEN ${MemoryFtsTable.embedding} IS NOT NULL THEN 1 ELSE 0 END`,
                }),
          },
        })
        .run()
        .pipe(Effect.orDie)
      if (deps?.vectorStore) {
        // A re-indexed row whose new embedding is NULL must not keep the previous body's vector in the cache.
        const row = yield* db
          .select({ id: MemoryFtsTable.id })
          .from(MemoryFtsTable)
          .where(eq(MemoryFtsTable.path, p.absPath))
          .get()
          .pipe(Effect.orDie)
        if (row && vec) deps.vectorStore.upsert(String(row.id), vec)
        if (row && !vec) deps.vectorStore.invalidate(String(row.id))
      }
      // sync entities shadow table for this memory_id (non-blocking but awaited)
      try {
        const row2 = yield* db
          .select({ id: MemoryFtsTable.id })
          .from(MemoryFtsTable)
          .where(eq(MemoryFtsTable.path, p.absPath))
          .get()
          .pipe(Effect.orDie)
        if (row2) {
          const ents = extractEntities(p.body)
          yield* db.run(sql`DELETE FROM memory_entities WHERE memory_id = ${row2.id}`).pipe(Effect.orDie)
          for (const e of ents) {
            const lower = e.toLowerCase()
            yield* db.run(sql`INSERT INTO memory_entities (entity, memory_id) SELECT ${lower}, ${row2.id} WHERE NOT EXISTS (SELECT 1 FROM memory_entities WHERE memory_id = ${row2.id} AND entity = ${lower})`).pipe(Effect.orDie)
          }
        }
      } catch {
        // entities table may not exist yet
      }
      // The file changed since gc removed its row, so it counts as new content again.
      if (tombstones.has(p.absPath)) yield* db.run(sql`DELETE FROM memory_gc_tombstones WHERE path = ${p.absPath}`).pipe(Effect.orDie)
      indexedCount++
    }

    return { indexed: indexedCount, pruned, backfilled }
  })
}
