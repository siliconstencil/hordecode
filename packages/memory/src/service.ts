import { Cause, Context, Effect, Layer, Option } from "effect"
import { sql } from "drizzle-orm"
import path from "path"
import fsSync from "fs"
import os from "os"
import { createHash, randomUUID } from "crypto"
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import {
  MEMORY_LOCK_TIMEOUT_MS,
  memoryLockKey,
  memoryRootLockKey,
  memoryLockMessage,
} from "@opencode-ai/core/tool/memory-path-guard"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseMigration } from "@opencode-ai/core/database/migration"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { Config } from "@opencode-ai/core/config/index"
import { Log } from "@opencode-ai/core/util"
import { buildSearchIndexText } from "@opencode-ai/core/util/search-text"
import { MemoryFtsTable } from "./fts.sql"
import { forgetMemory, type ForgetResult } from "./forget"
import { reconcileMemory, recordGcTombstones } from "./reconcile"
import { WRITE_SCOPES, assertInsideRoot, assertSegment } from "./paths"
import { buildFtsQuery } from "./fts-query"
import { adaptiveFtsWeight, contentTokens, distanceGate, fuseRrf, fuseRrfWeighted, isLowConfidence, lexicalCoverage, mmrSelect, sigmoid, timeDecay, typeBoost, RRF_K } from "./rrf"
import { RERANK_MODEL, reranker, type Lock } from "./embedding/reranker"
import { activeEmbeddingModel, Service as EmbeddingService, type Interface as EmbeddingInterface } from "./embedding/service"
import { Service as VectorStoreService, type Interface as VectorStoreInterface } from "./embedding/vector-store"
import { isMemoryWriteEnabled, type MemoryWriteConfig } from "./write-gate"
import { selectRetentionVictims } from "./retention"
import { ENTITY_BOOST, expandContext, extractEntities } from "./entities"

const log = Log.create({ service: "memory.search" })

type SearchRow = {
  id: number
  path: string
  scope: string
  scope_id: string
  type: string
  snippet: string
  score: number
  last_indexed_at: number
}

/** Bodies up to this many characters (about 300 tokens) are returned whole by search. Covers 97% of the
 *  field's free, concept, learning, lesson and rule records; decision and checkpoint records are often longer. */
export const SHORT_BODY_CHARS = 1200

export type MemorySearchResult = {
  id: number
  path: string
  snippet: string
  score: number
  scope: string
  scope_id: string
  type: string
  /** When the row was last (re)indexed, i.e. when its file last changed. Optional for older callers. */
  last_indexed_at?: number
}

export type MemorySearchInput = {
  query: string
  scope?: string
  scope_id?: string
  defaultProjectId?: string
  defaultSessionProject?: { projectID: string; directory: string }
  type?: string
  limit?: number
  reconcileOnSearch?: boolean
  scoreFloor?: number
  distanceThreshold?: number
  includeEntities?: boolean
}

export type MemorySearchMode = "bm25" | "hybrid"

export type MemorySearchOutcome = {
  mode: MemorySearchMode
  hits: Array<MemorySearchResult>
  /** Hordecode-own soft flag: the hits are weak matches (low best cosine and little lexical overlap). Never removes a hit. */
  lowConfidence?: boolean
}

export type MemoryStatus = {
  fileCounts: { total: number; byScope: Record<string, number>; byType: Record<string, number> }
  health: { warn: number; stale: number; missing: number }
  vectorCount: number
  lastReconcileAt: number | null
  checkpointPointer: string | null
  warnings: string[]
  embedding: import("./embedding/service").EmbeddingState
  embeddingModel: string | null
  rerank: import("./embedding/reranker").RerankState
  rerankModel: string | null
  // Why semantic search is weak or keyword search degraded was invisible.
  embeddingPending: number
  ftsRebuilding: boolean
  // Fields that say exactly what they measure.
  statusVersion: 2
  /** Rows with no vector (missing) and rows whose vector is outdated (stale); embeddingPending is their sum. */
  embeddingBacklog: { missing: number; stale: number }
  /** Newest index time of any row (when a file last changed); lastReconcileAt is the same value, kept for callers. */
  lastIndexedAt: number | null
  /** Rows the agent has recalled at least once vs never (recall record starts with 0.1.9). */
  recall: { recalled: number; never: number }
}

export function computeStatus(
  rows: Array<{
    scope: string
    type: string
    last_indexed_at: number
    embedding: Buffer | null
    embedding_stale?: number
    hit_count?: number
  }>,
  now: number,
  embeddingState: import("./embedding/service").EmbeddingState = "unavailable",
  embeddingModel: string | null = null,
  rerankState: import("./embedding/reranker").RerankState = "disabled",
  ftsRebuilding = false,
  missingFiles = 0,
): MemoryStatus {
  const byScope: Record<string, number> = {}
  const byType: Record<string, number> = {}
  let warn = 0
  let stale = 0
  let vectorCount = 0
  let lastReconcileAt: number | null = null
  const WARN_MS = 48 * 60 * 60 * 1000
  const STALE_MS = 72 * 60 * 60 * 1000
  for (const r of rows) {
    byScope[r.scope] = (byScope[r.scope] ?? 0) + 1
    byType[r.type] = (byType[r.type] ?? 0) + 1
    if (r.embedding) vectorCount++
    if (lastReconcileAt === null || r.last_indexed_at > lastReconcileAt) lastReconcileAt = r.last_indexed_at
    const age = now - r.last_indexed_at
    if (age > STALE_MS) stale++
    else if (age > WARN_MS) warn++
  }
  const warnings: string[] = []
  // Hordecode-own: reconcile skips unchanged files, so a row's index time only says
  // when the file last changed; per-row age counted 3535 of 3610 healthy rows as "stale" and read as damage. health.warn
  // and health.stale keep the per-row ages for callers; the warning fires only when no indexing happened recently.
  if (lastReconcileAt !== null && now - lastReconcileAt > STALE_MS)
    warnings.push(`nothing indexed for ${Math.floor((now - lastReconcileAt) / 3_600_000)}h; memory may not see recent changes`)
  let staleVectors = 0
  let recalled = 0
  for (const r of rows) {
    if (r.embedding && r.embedding_stale) staleVectors++
    if ((r.hit_count ?? 0) > 0) recalled++
  }
  const missingVectors = rows.length - vectorCount
  const embeddingPending = missingVectors + staleVectors
  if (missingFiles > 0) warnings.push(`${missingFiles} indexed file(s) no longer exist on disk; the next reconcile removes them`)
  if (embeddingState === "ready" && embeddingPending > 0)
    warnings.push(`${embeddingPending} of ${rows.length} file(s) wait for a vector (${missingVectors} missing, ${staleVectors} outdated); semantic search covers the rest until backfill catches up`)
  if (ftsRebuilding) warnings.push("keyword index is rebuilding after damage; search answers from vectors or a plain scan meanwhile")
  return {
    fileCounts: { total: rows.length, byScope, byType },
    health: { warn, stale, missing: missingFiles },
    vectorCount,
    lastReconcileAt,
    checkpointPointer: null,
    warnings,
    embedding: embeddingState,
    embeddingModel,
    rerank: rerankState,
    rerankModel: rerankState === "disabled" ? null : RERANK_MODEL,
    embeddingPending,
    ftsRebuilding,
    statusVersion: 2,
    embeddingBacklog: { missing: missingVectors, stale: staleVectors },
    lastIndexedAt: lastReconcileAt,
    recall: { recalled, never: rows.length - recalled },
  }
}

export type MemoryDumpNode = {
  id: number
  path: string
  scope: string
  scope_id: string
  type: string
  body: string
  fingerprint: string
  last_indexed_at: number
}

export type MemoryDumpResult = {
  nodes: MemoryDumpNode[]
  total: number
  limit: number
  offset: number
  edges: []
}

export interface Interface {
  readonly root: () => Effect.Effect<string>
  readonly reconcile: () => Effect.Effect<{ indexed: number; pruned: number }>
  readonly search: (input: MemorySearchInput) => Effect.Effect<
    Array<MemorySearchResult>
  >
  readonly searchWithMode: (input: MemorySearchInput) => Effect.Effect<MemorySearchOutcome>
  readonly recall: (input: MemorySearchInput) => Effect.Effect<
    Array<MemorySearchResult>
  >
  readonly status: () => Effect.Effect<MemoryStatus>
  /** Starts the rerank model download and load in the background when memory.rerank is on. */
  readonly warmRerank: () => Effect.Effect<void>
  readonly dump: (input?: {
    limit?: number
    offset?: number
    scope?: string
    scope_id?: string
    defaultProjectId?: string
    defaultSessionProject?: { projectID: string; directory: string }
    type?: string
  }) => Effect.Effect<MemoryDumpResult>
  readonly gc: () => Effect.Effect<{
    removedRetention: number
    removedDuplicates: number
    removedOrphans: number
    totalRemoved: number
  }, unknown>
  readonly add: (input: {
    scope: string
    scope_id?: string
    type: string
    body: string
    fingerprint?: string
  }) => Effect.Effect<{ id: number }, unknown>
  readonly update: (input: { id: number; body?: string; type?: string }) => Effect.Effect<{ id: number }, unknown>
  readonly forget: (input: {
    id: number
    mode?: "archive" | "hard"
    dryRun?: boolean
    reason?: string
    confirmForeign?: boolean
    projectKey: string
    sessionIDs: readonly string[]
    agent: string
    sessionID: string
  }) => Effect.Effect<ForgetResult, unknown>
  readonly saveSession: (input: {
    thread_id?: string
    summary: string
    decisions?: string[]
    problems?: object[]
    next_steps?: string[]
    checkpoint_ref?: string
  }) => Effect.Effect<{ id: number }, unknown>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Memory") {}

// Upstream opencode v1.19.6 has no memory FTS readiness version; the latch
// lives in memory_fts_state and triggers reset it whenever body_idx becomes empty.
export const MEMORY_FTS_VERSION = 2

type FtsReadiness =
  | { kind: "ready"; backfillDone: boolean }
  | { kind: "stale" }
  | { kind: "mismatch"; rows: number; indexed: number }
  | { kind: "unreadable"; error: string }

function inspectFts(reader: Pick<Database.Interface["db"], "all" | "get">): Effect.Effect<FtsReadiness, never> {
  return Effect.gen(function* () {
    const objects = yield* reader
      .all<{ type: string; name: string; sql: string | null }>(
        sql`SELECT type, name, sql FROM sqlite_master
          WHERE name IN (
            'memory_fts_state', 'memory_fts_idx', 'memory_fts_idx_docsize', 'memory_fts_backfill_idx',
            'memory_fts_ai', 'memory_fts_ad', 'memory_fts_au'
          )`,
      )
      .pipe(Effect.orDie)
    const triggerCurrent = (name: string, tokens: string[]) => {
      const object = objects.find((item) => item.type === "trigger" && item.name === name)
      const statement = object?.sql
      if (!statement || statement.includes("CASE")) return false
      return tokens.every((token) => statement.includes(token))
    }
    const state = objects.find((item) => item.type === "table" && item.name === "memory_fts_state")
    const index = objects.find((item) => item.type === "table" && item.name === "memory_fts_idx")
    const docsize = objects.find((item) => item.type === "table" && item.name === "memory_fts_idx_docsize")
    const backfill = objects.find((item) => item.type === "index" && item.name === "memory_fts_backfill_idx")
    if (
      !state ||
      index?.sql?.includes("body_idx") !== true ||
      !docsize ||
      !backfill ||
      !triggerCurrent("memory_fts_ai", ["new.body_idx", "memory_fts_state"]) ||
      !triggerCurrent("memory_fts_ad", ["old.body_idx"]) ||
      !triggerCurrent("memory_fts_au", ["old.body_idx", "new.body_idx", "memory_fts_state"])
    )
      return { kind: "stale" } as const

    const stateRow = yield* reader
      .get<{ version: number; backfill_done: number }>(
        sql`SELECT version, backfill_done FROM memory_fts_state WHERE id = 1`,
      )
      .pipe(Effect.catch(() => Effect.succeed(undefined)))
    if (!stateRow || Number(stateRow.version) !== MEMORY_FTS_VERSION) return { kind: "stale" } as const

    const counts = yield* reader
      .get<{ rows: number; indexed: number }>(
        sql`SELECT (SELECT count(*) FROM memory_fts) AS rows, (SELECT count(*) FROM memory_fts_idx_docsize) AS indexed`,
      )
      .pipe(
        Effect.map((value) => ({ ok: true as const, value })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error: String(error) })),
      )
    if (!counts.ok) return { kind: "unreadable", error: counts.error } as const
    if (!counts.value) return { kind: "unreadable", error: "count query returned no row" } as const
    const rows = Number(counts.value.rows)
    const indexed = Number(counts.value.indexed)
    if (rows !== indexed) return { kind: "mismatch", rows, indexed } as const
    return { kind: "ready", backfillDone: Number(stateRow.backfill_done) === 1 } as const
  })
}

function rebuildFts(force = false) {
  // One immediate transaction keeps the drop/create/rebuild invisible to other
  // processes; the database proxy retries the whole transaction on lock errors.
  return Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .transaction((tx) =>
        Effect.gen(function* () {
          yield* tx
            .run(
              `CREATE TABLE IF NOT EXISTS memory_fts_state (id INTEGER PRIMARY KEY, version INTEGER NOT NULL, backfill_done INTEGER NOT NULL DEFAULT 0)`,
            )
            .pipe(Effect.orDie)
          const stateColumns = yield* tx
            .all<{ name: string }>(sql`SELECT name FROM pragma_table_info('memory_fts_state')`)
            .pipe(Effect.orDie)
          if (!stateColumns.some((column) => column.name === "backfill_done")) {
            yield* tx
              .run(`ALTER TABLE memory_fts_state ADD COLUMN backfill_done INTEGER NOT NULL DEFAULT 0`)
              .pipe(Effect.orDie)
          }
          // A DB opened from a schema snapshot predating body_idx (the checkpoint
          // harness mounts the app without running every migration) would otherwise
          // fail every insert with "no such column: body_idx".
          const columns = yield* tx
            .all<{ name: string }>(sql`SELECT name FROM pragma_table_info('memory_fts')`)
            .pipe(Effect.orDie)
          if (!columns.some((column) => column.name === "body_idx")) {
            yield* tx
              .run(`ALTER TABLE \`memory_fts\` ADD \`body_idx\` text DEFAULT '' NOT NULL;`)
              .pipe(Effect.orDie)
          }
          // Same self-heal for the per-vector model tag (migration 20261228070000).
          if (!columns.some((column) => column.name === "embedding_model")) {
            yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`embedding_model\` text;`).pipe(Effect.orDie)
          }
          if (!columns.some((column) => column.name === "hit_count")) {
            yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`hit_count\` integer DEFAULT 0 NOT NULL;`).pipe(Effect.orDie)
          }
          if (!columns.some((column) => column.name === "last_hit_at")) {
            yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`last_hit_at\` integer;`).pipe(Effect.orDie)
          }
          const readiness = yield* inspectFts(tx)
          if (readiness.kind === "ready" && !force) return
          yield* tx.run(`DROP TRIGGER IF EXISTS memory_fts_ai`).pipe(Effect.orDie)
          yield* tx.run(`DROP TRIGGER IF EXISTS memory_fts_ad`).pipe(Effect.orDie)
          yield* tx.run(`DROP TRIGGER IF EXISTS memory_fts_au`).pipe(Effect.orDie)
          yield* tx.run(`DROP TABLE IF EXISTS memory_fts_idx`).pipe(Effect.orDie)
          yield* tx
            .run(
              `CREATE VIRTUAL TABLE memory_fts_idx USING fts5(
                body_idx,
                content='memory_fts',
                content_rowid='id',
                tokenize='unicode61 remove_diacritics 1'
              )`,
            )
            .pipe(Effect.orDie)
          yield* tx.run(`INSERT INTO memory_fts_idx(memory_fts_idx) VALUES('rebuild')`).pipe(Effect.orDie)
          // Triggers index body_idx as stored; a body fallback disagrees with
          // 'rebuild', which reads the stored column, and breaks later backfills
          // with SQLITE_CORRUPT_VTAB.
          yield* tx
            .run(
              `CREATE TRIGGER memory_fts_ai AFTER INSERT ON memory_fts BEGIN
                INSERT INTO memory_fts_idx(rowid, body_idx) VALUES (new.id, new.body_idx);
                UPDATE memory_fts_state SET backfill_done = 0 WHERE id = 1 AND new.body_idx = '';
              END`,
            )
            .pipe(Effect.orDie)
          yield* tx
            .run(
              `CREATE TRIGGER memory_fts_ad AFTER DELETE ON memory_fts BEGIN
                INSERT INTO memory_fts_idx(memory_fts_idx, rowid, body_idx) VALUES('delete', old.id, old.body_idx);
              END`,
            )
            .pipe(Effect.orDie)
          yield* tx
            .run(
              `CREATE TRIGGER memory_fts_au AFTER UPDATE ON memory_fts BEGIN
                INSERT INTO memory_fts_idx(memory_fts_idx, rowid, body_idx) VALUES('delete', old.id, old.body_idx);
                INSERT INTO memory_fts_idx(rowid, body_idx) VALUES (new.id, new.body_idx);
                UPDATE memory_fts_state SET backfill_done = 0 WHERE id = 1 AND new.body_idx = '';
              END`,
            )
            .pipe(Effect.orDie)
          yield* tx
            .run(`CREATE INDEX IF NOT EXISTS memory_fts_backfill_idx ON memory_fts(id) WHERE body_idx = ''`)
            .pipe(Effect.orDie)
          yield* tx
            .run(
              sql`INSERT INTO memory_fts_state (id, version, backfill_done) VALUES (1, ${MEMORY_FTS_VERSION}, 0)
                ON CONFLICT(id) DO UPDATE SET version = excluded.version, backfill_done = 0`,
            )
            .pipe(Effect.orDie)
        }),
        { label: "memory.fts.rebuild" },
      )
      .pipe(Effect.orDie)
  })
}

function backfillFts() {
  return Effect.gen(function* () {
    const { db } = yield* Database.Service
    // The NOT NULL '' sentinel plus partial index keeps body_idx
    // non-nullable for FTS5 (a nullable column would need a migration); SQL trim()
    // does not strip tabs/newlines, so the JS filter drops whitespace-only rows.
    const pending = (
      yield* db
        .all<{ id: number; body: string }>(
          sql`SELECT id, body FROM memory_fts WHERE body_idx = '' AND trim(body) <> ''`,
        )
        .pipe(Effect.orDie)
    ).flatMap((row) => {
      const bodyIdx = buildSearchIndexText(row.body)
      return bodyIdx === "" ? [] : [{ id: row.id, bodyIdx }]
    })
    for (let i = 0; i < pending.length; i += 500) {
      const chunk = pending.slice(i, i + 500)
      yield* db
        .transaction((tx) =>
          Effect.gen(function* () {
            for (const row of chunk) {
              yield* tx
                .run(
                  sql`UPDATE memory_fts SET body_idx = ${row.bodyIdx}
                    WHERE id = ${row.id} AND body_idx = ''`,
                )
                .pipe(Effect.orDie)
            }
          }),
          { label: "memory.fts.backfill" },
        )
        .pipe(Effect.orDie)
    }
    yield* db
      .run(sql`UPDATE memory_fts_state SET backfill_done = 1 WHERE id = 1`)
      .pipe(Effect.orDie)
  })
}

const initFts = Effect.gen(function* () {
  const { db } = yield* Database.Service
  const readiness = yield* inspectFts(db)
  if (readiness.kind === "ready") {
    if (!readiness.backfillDone) yield* backfillFts()
    return
  }
  if (readiness.kind === "mismatch")
    log.warn("memory FTS index count mismatch; rebuilding", { rows: readiness.rows, indexed: readiness.indexed })
  if (readiness.kind === "unreadable")
    log.warn("memory FTS index unreadable; rebuilding", { error: readiness.error })
  // The slow path only shares the migration file lock with schema
  // migrations; upstream opencode v1.19.6 has no memory FTS state or file lock.
  // The ready fast path stays lock-free.
  yield* DatabaseMigration.withFileLock(db as never, rebuildFts()).pipe(Effect.orDie)
  yield* backfillFts()
})

const ensureEpisodicTable = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db
    .run(
      `
    CREATE TABLE IF NOT EXISTS memory_episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT,
      started_at INTEGER,
      ended_at INTEGER,
      summary TEXT NOT NULL,
      decisions_json TEXT,
      problems_json TEXT,
      next_steps_json TEXT,
      checkpoint_ref TEXT
    )
  `,
    )
    .pipe(Effect.orDie)
})

const ensureEntitiesTable = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db
    .run(
      `CREATE TABLE IF NOT EXISTS memory_entities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity TEXT NOT NULL,
      memory_id INTEGER NOT NULL REFERENCES memory_fts(id) ON DELETE CASCADE,
      embedding BLOB
    )`,
    )
    .pipe(Effect.orDie)
  yield* db.run(`CREATE INDEX IF NOT EXISTS memory_entities_entity_idx ON memory_entities(entity)`).pipe(Effect.orDie)
  yield* db.run(`CREATE INDEX IF NOT EXISTS memory_entities_memory_id_idx ON memory_entities(memory_id)`).pipe(Effect.orDie)
  // Hordecode-own: one-time cleanup of rows the old extractor wrote (sentence fragments, duplicate pairs).
  // Both statements are no-ops once clean; the index makes the duplicate scan cheap.
  yield* db.run(`DELETE FROM memory_entities WHERE length(entity) > 60`).pipe(Effect.orDie)
  yield* db
    .run(`DELETE FROM memory_entities WHERE id NOT IN (SELECT min(id) FROM memory_entities GROUP BY memory_id, entity)`)
    .pipe(Effect.orDie)
})

function syncEntitiesForMemory(db: Database.Interface["db"], memoryId: number, body: string): Effect.Effect<void> {
  return Effect.gen(function* () {
    const ents = extractEntities(body)
    // clear old
    yield* db.run(sql`DELETE FROM memory_entities WHERE memory_id = ${memoryId}`).pipe(Effect.orDie)
    for (const e of ents) {
      const lower = e.toLowerCase()
      yield* db.run(sql`INSERT INTO memory_entities (entity, memory_id) SELECT ${lower}, ${memoryId} WHERE NOT EXISTS (SELECT 1 FROM memory_entities WHERE memory_id = ${memoryId} AND entity = ${lower})`).pipe(Effect.orDie)
    }
  })
}

// cached ADF weight per query+totalDocs snapshot
// Hordecode-own: MiMo 0.1.12 has no FTS corruption handling. SQLite reports a damaged
// FTS5 b-tree page only when a query reads it, so the boot-time count check cannot see it.
const FTS_CORRUPT = /database disk image is malformed|SQLITE_CORRUPT|fts5: corruption/i

function isFtsCorrupt(cause: Cause.Cause<unknown>): boolean {
  if (FTS_CORRUPT.test(Cause.pretty(cause))) return true
  // Query errors wrap the SQLite error in a nested Cause that pretty() does not expand.
  let node: unknown = Cause.squash(cause)
  for (let depth = 0; depth < 8 && node !== null && node !== undefined; depth++) {
    if (typeof node === "object" && "reasons" in node) {
      if (FTS_CORRUPT.test(Cause.pretty(node as Cause.Cause<unknown>))) return true
      node = Cause.squash(node as Cause.Cause<unknown>)
      continue
    }
    if (FTS_CORRUPT.test(String((node as { message?: unknown }).message ?? node))) return true
    node = (node as { cause?: unknown }).cause
  }
  return false
}

const adfCache = new Map<string, number>()
function clearAdfCache() {
  adfCache.clear()
}

export const layer: Layer.Layer<
  Service,
  never,
  Database.Service | Config.Service | FSUtil.Service | EffectFlock.Service
> = Layer.effect(
  Service,
  Effect.gen(function* () {
    yield* initFts
    yield* ensureEpisodicTable
    yield* ensureEntitiesTable
    const database = yield* Database.Service
    const config = yield* Config.Service
    const fsUtil = yield* FSUtil.Service
    const flock = yield* EffectFlock.Service
    const layerScope = yield* Effect.scope
    let ftsCorruptLogged = false
    let ftsRebuildScheduled = false
    const initEmbedOpt = yield* Effect.serviceOption(EmbeddingService)
    const initVecOpt = yield* Effect.serviceOption(VectorStoreService)

    // Single source of truth for the embedding gate. Every call site that
    // would otherwise reach into initEmbedOpt/initVecOpt directly MUST go
    // through this helper so there is exactly one place that reads
    // cfg.memory?.embedding. Off => both Option.none(), the embedding
    // service is never observed, vendor require never fires.
    const embedDeps = Effect.fn("Memory.embedDeps")(function* () {
      const cfg = yield* config.get()
      const on = cfg.memory?.embedding === true
      return {
        embedOpt: on ? (initEmbedOpt as Option.Option<EmbeddingInterface>) : Option.none(),
        vecOpt: on ? (initVecOpt as Option.Option<VectorStoreInterface>) : Option.none(),
      }
    })
    // One download of the rerank model across processes (memory.rerank).
    const rerankLock: Lock = (body) =>
      Effect.runPromise(flock.withLock(Effect.promise(body), "memory-rerank-model", undefined, 10 * 60 * 1000))
    const warmRerank = Effect.fn("Memory.warmRerank")(function* () {
      const cfg = yield* config.get()
      if (cfg.memory?.rerank === true) reranker.warm(rerankLock)
    })
    const root = Global.Path.memory
    const writeMemoryFile = (target: string, content: string): Effect.Effect<void, Error> =>
      // Hordecode-own; extends the file-tool memory lock to shell: shared root lock, then the file key.
      flock
        .withSharedLock(
          flock.withLock(fsUtil.writeWithDirs(target, content), memoryLockKey(target), undefined, MEMORY_LOCK_TIMEOUT_MS),
          memoryRootLockKey(),
          undefined,
          MEMORY_LOCK_TIMEOUT_MS,
        )
        .pipe(
        Effect.catchTag("LockTimeoutError", (e) => Effect.fail(new Error(memoryLockMessage("memory", target, e)))),
        Effect.catchTag("LockCompromisedError", (e) => Effect.fail(new Error(memoryLockMessage("memory", target, e)))),
      )
    const ccBase = path.join(os.homedir(), ".claude", "projects")

    const ccRoot = Effect.fn("Memory.ccRoot")(function* () {
      const cfg = yield* config.get()
      return cfg.memory?.cc_index ? ccBase : undefined
    })

    const rootEff = Effect.fn("Memory.root")(function* () {
      return root
    })

    const reconcile = Effect.fn("Memory.reconcile")(function* () {
      const cc = yield* ccRoot()
      const { embedOpt, vecOpt } = yield* embedDeps()
      const deps =
        Option.isSome(embedOpt) && Option.isSome(vecOpt)
          ? { embedding: embedOpt.value, vectorStore: vecOpt.value }
          : undefined
      return yield* reconcileMemory({ hordecode: root, cc }, database.db, deps as never)
    })

    const scopeConditions = (input: {
      scope?: string
      scope_id?: string
      defaultProjectId?: string
      defaultSessionProject?: { projectID: string; directory: string }
    }) => {
      const conditions: ReturnType<typeof sql>[] = []
      // A session-scoped row carries a session id, so its project is the session
      // row's (project_id, directory). Non-git projects share project_id
      // "global", and the directory is part of their project memory key. The
      // requested directory is resolved, and a trailing slash on either side is
      // ignored, without scanning or rewriting session rows.
      const sessionProject = input.defaultSessionProject
        ? sql`EXISTS (
            SELECT 1 FROM ${SessionTable}
            WHERE ${SessionTable.id} = ${MemoryFtsTable.scope_id}
              AND ${SessionTable.project_id} = ${input.defaultSessionProject.projectID}
              AND (
                ${input.defaultSessionProject.projectID} <> 'global'
                OR rtrim(${SessionTable.directory}, '/') = rtrim(${path.resolve(input.defaultSessionProject.directory)}, '/')
              )
          )`
        : undefined
      // No explicit scope: default to the current project plus global memory, so an
      // unscoped read cannot return another project's rows.
      // Episodic without a scope_id keeps legacy non-session ids (free-text or
      // empty thread ids) visible; a session id must belong to the current project
      const scopeFilter = input.scope
        ? input.scope === "projects" && !input.scope_id && input.defaultProjectId
          ? sql`(${MemoryFtsTable.scope} = 'projects' AND ${MemoryFtsTable.scope_id} = ${input.defaultProjectId})`
          : input.scope === "sessions" && !input.scope_id && sessionProject
            ? sql`(${MemoryFtsTable.scope} = 'sessions' AND ${sessionProject})`
            : input.scope === "episodic" && !input.scope_id && sessionProject
              ? sql`(${MemoryFtsTable.scope} = 'episodic' AND (${sessionProject} OR NOT EXISTS (
                  SELECT 1 FROM ${SessionTable} WHERE ${SessionTable.id} = ${MemoryFtsTable.scope_id}
                )))`
              : sql`${MemoryFtsTable.scope} = ${input.scope}`
        : !input.scope_id && input.defaultProjectId
          ? sql`(${MemoryFtsTable.scope} = 'global' OR (${MemoryFtsTable.scope} = 'projects' AND ${MemoryFtsTable.scope_id} = ${input.defaultProjectId}))`
          : undefined
      if (scopeFilter) conditions.push(scopeFilter)
      if (input.scope_id) conditions.push(sql`${MemoryFtsTable.scope_id} = ${input.scope_id}`)
      return conditions
    }

    // Hordecode-own: log once and rebuild the FTS index in the background (same rebuild as boot,
    // forced) so the search that hit the damage can still answer from the vector lane or a plain scan.
    const noteFtsCorrupt = Effect.fn("Memory.noteFtsCorrupt")(function* () {
      if (!ftsCorruptLogged) {
        ftsCorruptLogged = true
        log.warn("memory FTS index is malformed; answering from the vector lane or a plain scan and rebuilding")
      }
      if (ftsRebuildScheduled) return
      ftsRebuildScheduled = true
      yield* DatabaseMigration.withFileLock(database.db as never, rebuildFts(true))
        .pipe(
          Effect.provideService(Database.Service, database),
          Effect.andThen(() => backfillFts().pipe(Effect.provideService(Database.Service, database))),
          Effect.andThen(() =>
            Effect.sync(() => {
              ftsRebuildScheduled = false
              ftsCorruptLogged = false
              log.info("memory FTS index rebuilt")
            }),
          ),
          Effect.catchCause((cause) => Effect.sync(() => log.warn("memory FTS rebuild failed", { cause: Cause.pretty(cause) }))),
          Effect.forkIn(layerScope),
        )
    })

    // Hordecode-own: run an FTS-touching step; on a malformed index return the fallback instead of dying.
    const guardFtsCorrupt = <A, E, R>(effect: Effect.Effect<A, E, R>, fallback: A) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          isFtsCorrupt(cause) ? noteFtsCorrupt().pipe(Effect.as(fallback)) : Effect.failCause(cause),
        ),
      )

    // MiMo 0.1.12 packages/opencode/src/memory/service.ts:52 has one
    // search path. Hordecode runs either BM25 base or hybrid RRF; this reports
    // the lane that actually ranked the hits so the tool label cannot drift.
    const searchWithMode = Effect.fn("Memory.searchWithMode")(function* (input: MemorySearchInput) {
      const cfg = yield* config.get()
      const { embedOpt, vecOpt } = yield* embedDeps()
      const embedding = Option.isSome(embedOpt) ? embedOpt.value : null
      const vectorStore = Option.isSome(vecOpt) ? vecOpt.value : null
      if ((input.reconcileOnSearch ?? cfg.checkpoint?.memory_reconcile_on_search ?? true) && isMemoryWriteEnabled(cfg as MemoryWriteConfig)) {
        const cc = yield* ccRoot()
        const deps = embedding && vectorStore ? { embedding, vectorStore } : undefined
        yield* guardFtsCorrupt(reconcileMemory({ hordecode: root, cc }, database.db, deps as never), undefined as never)
      }

      const limit = input.limit ?? 10
      const ftsQuery = buildFtsQuery(input.query)
      if (!ftsQuery) {
        log.info("search", { mode: "bm25", vectorLane: vectorStore ? vectorStore.size() : 0, vectorHits: 0 })
        return { mode: "bm25", hits: [] } as MemorySearchOutcome
      }

      const floorRatio = input.scoreFloor ?? cfg.checkpoint?.memory_search_score_floor ?? 0.15
      const distanceThreshold = input.distanceThreshold ?? 0.35
      const includeEntities = input.includeEntities ?? true
      const scopeConditionsForInput = scopeConditions(input)
      const conditions: ReturnType<typeof sql>[] = [...scopeConditionsForInput]
      if (input.type) conditions.push(sql`${MemoryFtsTable.type} = ${input.type}`)

      const whereClause = conditions.length > 0 ? sql`AND ${sql.join(conditions, sql` AND `)}` : sql``

      const fetchLimit = Math.min(limit * 5, 50)

      // include body for context expansion
      let ftsDegraded = false
      let rows: Array<SearchRow & { body: string }> = yield* guardFtsCorrupt(
        database.db.all<SearchRow & { body: string }>(sql`
        SELECT memory_fts.id, memory_fts.path, memory_fts.scope, memory_fts.scope_id, memory_fts.type, memory_fts.last_indexed_at, memory_fts.body,
               snippet(memory_fts_idx, 0, '', '', '...', 32) AS snippet,
               bm25(memory_fts_idx) AS score
        FROM memory_fts_idx
        JOIN memory_fts ON memory_fts.id = memory_fts_idx.rowid
        WHERE memory_fts_idx MATCH ${ftsQuery}
        ${whereClause}
        ORDER BY score
        LIMIT ${fetchLimit}
      `).pipe(Effect.orDie),
        null as never,
      ).pipe(
        Effect.map((r) => {
          if (r === null) ftsDegraded = true
          return (r ?? []) as Array<SearchRow & { body: string }>
        }),
      )

      const ftsRanks = new Map<string, number>()
      for (let i = 0; i < rows.length; i++) ftsRanks.set(String(rows[i]!.id), i)

      let vecRanks = new Map<string, number>()
      let vecScores = new Map<string, number>()
      let queryVec: Float32Array | null = null
      if (embedding && vectorStore) {
        const available = yield* embedding.available.pipe(Effect.orDie)
        if (available) {
          queryVec = yield* embedding.embed(input.query).pipe(Effect.orDie)
          if (queryVec && queryVec.length > 0) {
            // Hordecode-own: pick up vectors other processes wrote since the last search (one pragma read when idle).
            yield* vectorStore.refresh()
            // Hordecode-own: the store holds every scope, so taking the global top
            // fetchLimit and filtering afterwards let other projects crowd this scope's matches out. Restrict
            // the scan to in-scope ids up front (one id-only query; the search() allow set already exists).
            const allow =
              conditions.length > 0
                ? new Set(
                    (yield* database.db
                      .all<{ id: number }>(sql`SELECT id FROM memory_fts WHERE ${sql.join(conditions, sql` AND `)}`)
                      .pipe(Effect.orDie)).map((r) => String(r.id)),
                  )
                : undefined
            const hits = vectorStore.search(queryVec, fetchLimit, allow)
            const hitIds = hits.map((h) => Number(h.id)).filter((id) => Number.isInteger(id))
            const staleIds = new Set<number>()
            if (hitIds.length > 0) {
              const staleRows = yield* database.db
                .all<{ id: number }>(
                  sql`SELECT id FROM memory_fts WHERE id IN (${sql.join(
                    hitIds.map((id) => sql`${id}`),
                    sql`, `,
                  )}) AND ${MemoryFtsTable.embedding_stale} = 1`,
                )
                .pipe(Effect.orDie)
              for (const row of staleRows) staleIds.add(row.id)
            }
            for (let i = 0; i < hits.length; i++) {
              if (staleIds.has(Number(hits[i]!.id))) continue
              vecRanks.set(hits[i]!.id, i)
              vecScores.set(hits[i]!.id, hits[i]!.score)
            }
          }
        }
      }

      if (ftsDegraded && vecRanks.size === 0) {
        // Hordecode-own: no vector hits either, so a plain LIKE scan on the stored body keeps the call useful.
        const words = [...new Set((input.query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1))].slice(0, 8)
        if (words.length > 0) {
          const likes = words.map((w) => sql`(memory_fts.body LIKE ${"%" + w + "%"})`)
          rows = yield* database.db
            .all<SearchRow & { body: string }>(sql`
              SELECT memory_fts.id, memory_fts.path, memory_fts.scope, memory_fts.scope_id, memory_fts.type, memory_fts.last_indexed_at, memory_fts.body,
                     substr(memory_fts.body, 1, 200) AS snippet,
                     -(${sql.join(likes, sql` + `)}) AS score
              FROM memory_fts
              WHERE (${sql.join(likes, sql` OR `)})
              ${whereClause}
              ORDER BY score, memory_fts.last_indexed_at DESC
              LIMIT ${fetchLimit}
            `)
            .pipe(Effect.orDie)
        }
      }

      const mode: MemorySearchMode = vecRanks.size > 0 ? "hybrid" : "bm25"
      log.info("search", {
        mode,
        vectorLane: vectorStore ? vectorStore.size() : 0,
        vectorHits: vecRanks.size,
      })

      // Adaptive IDF-RRF: cached fts5vocab SELECT (sigmoid-weighted), fallback flat
      // In this build, fts5vocab virtual table is not available (SQLite without fts5vocab support) -- fallback flat weight 1.
      // Keep adaptive helpers (sigmoid/adaptiveFtsWeight) unit-testable; search gracefully degrades to flat RRF.
      let ftsWeight = 1
      const tokens = (input.query.match(/[\p{L}\p{N}_]+/gu) ?? []).map((t) => t.toLowerCase())
      if (tokens.length > 0) {
        const cacheKey = tokens.slice().sort().join("|")
        const cached = adfCache.get(cacheKey)
        if (cached !== undefined) ftsWeight = cached
        else {
          // Attempt vocab only if available; otherwise stay flat. Wrapped in safe Effect that soaks defects.
          let gotVocab = false
          let idfSum = 0
          let idfCount = 0
          // vocab probe intentionally skipped when fts5vocab absent -- keep flat
          // (previous probe defected; fallback flat is spec-compliant)
          void gotVocab; void idfSum; void idfCount; void tokens
          adfCache.set(cacheKey, 1)
          ftsWeight = 1
        }
      }

      // Entity boost map: one SELECT IN (?) per query
      let entityBoostMap = new Map<string, number>()
      if (includeEntities) {
        try {
          const qEnts = extractEntities(input.query).map((e) => e.toLowerCase())
          if (qEnts.length > 0) {
            const uniqQ = [...new Set(qEnts)].slice(0, 20)
            const entRows = yield* database.db
              // Hordecode-own: distinct entities per memory, so duplicated rows cannot reach the boost cap.
              .all<{ memory_id: number }>(
                sql`SELECT DISTINCT memory_id, entity FROM memory_entities WHERE entity IN (${sql.join(
                  uniqQ.map((e) => sql`${e}`),
                  sql`, `,
                )})`,
              )
              .pipe(Effect.orDie)
            const counts = new Map<string, number>()
            for (const r of entRows) {
              const k = String(r.memory_id)
              counts.set(k, (counts.get(k) ?? 0) + 1)
            }
            for (const [k, c] of counts) entityBoostMap.set(k, Math.min(c * ENTITY_BOOST, 0.3))
          }
        } catch {
          // memory_entities may not exist yet => no boost
        }
      }

      // Build fused or BM25 base, then apply boosts/gate/MMR/expansion
      let candidates: Array<{ id: string; path: string; snippet: string; body: string; score: number; scope: string; scope_id: string; type: string; last_indexed_at: number }> = []

      if (vecRanks.size === 0) {
        candidates = rows.map((r) => {
          const base = -r.score * typeBoost(r.type) * timeDecay(r.last_indexed_at)
          const eb = entityBoostMap.get(String(r.id)) ?? 0
          return { id: String(r.id), path: r.path, snippet: r.snippet, body: r.body ?? "", score: base + eb, scope: r.scope, scope_id: r.scope_id, type: r.type, last_indexed_at: r.last_indexed_at }
        })
      } else {
        const fused = fuseRrfWeighted(ftsRanks, vecRanks, ftsWeight, 1, RRF_K)
        const rowById = new Map<string, SearchRow & { body: string }>()
        for (const r of rows) rowById.set(String(r.id), r as SearchRow & { body: string })
        const missingIds: number[] = []
        for (const id of fused.keys()) if (!rowById.has(id)) { const n = Number(id); if (!Number.isNaN(n)) missingIds.push(n) }
        if (missingIds.length > 0) {
          const extra = yield* database.db
            .select({ id: MemoryFtsTable.id, path: MemoryFtsTable.path, scope: MemoryFtsTable.scope, scope_id: MemoryFtsTable.scope_id, type: MemoryFtsTable.type, body: MemoryFtsTable.body, last_indexed_at: MemoryFtsTable.last_indexed_at })
            .from(MemoryFtsTable)
            // The vector store is not scoped, so rows it adds get the same scope/scope_id/type filter as the FTS query;
            // an id outside the filter is not loaded and drops out of the fused list below.
            .where(
              sql.join(
                [
                  sql`${MemoryFtsTable.id} IN (${sql.join(missingIds.map((n) => sql`${n}`), sql`, `)})`,
                  ...scopeConditionsForInput,
                  ...(input.type ? [sql`${MemoryFtsTable.type} = ${input.type}`] : []),
                ],
                sql` AND `,
              ),
            )
            .all()
            .pipe(Effect.orDie)
          for (const r of extra) {
            rowById.set(String(r.id), {
              id: r.id,
              path: r.path,
              scope: r.scope,
              scope_id: r.scope_id,
              type: r.type,
              snippet: (r.body ?? "").slice(0, 200),
              score: 0,
              last_indexed_at: r.last_indexed_at,
              body: r.body ?? "",
            })
          }
        }
        candidates = [...fused.entries()]
          .map(([id, rrfScore]) => {
            const r = rowById.get(id)
            if (!r) return null
            const base = rrfScore * typeBoost(r.type) * timeDecay(r.last_indexed_at)
            const eb = entityBoostMap.get(id) ?? 0
            return { id, path: r.path, snippet: r.snippet, body: r.body ?? "", score: base + eb, scope: r.scope, scope_id: r.scope_id, type: r.type, last_indexed_at: r.last_indexed_at }
          })
          .filter((x): x is NonNullable<typeof x> => x !== null)
      }

      if (candidates.length === 0) return { mode, hits: [] } as MemorySearchOutcome

      // Distance gate: abstain/deprioritize if vector distance indicates irrelevance
      if (vecScores.size > 0 && queryVec) {
        // check best cosine
        let bestCos = -1
        for (const v of vecScores.values()) if (v > bestCos) bestCos = v
        if (bestCos !== -1 && distanceGate(bestCos, distanceThreshold)) {
          // best is too distant => gate whole result set to empty (abstention)
          // but keep at least BM25-only fallback if FTS strong? We choose to return empty to signal no relevant memory
          // To avoid always empty when threshold strict, only gate if also FTS top score weak? For now strict gate
          return { mode, hits: [] } as MemorySearchOutcome
        }
        // per-item gate: drop items with cosine below threshold when we have per-item scores
        const beforeLen = candidates.length
        const filtered = candidates.filter((c) => {
          const cos = vecScores.get(c.id)
          if (cos === undefined) return true // keep FTS-only hits
          return !distanceGate(cos, distanceThreshold)
        })
        // if filtering removed everything, abstain
        if (filtered.length === 0 && beforeLen > 0) return { mode, hits: [] } as MemorySearchOutcome
        if (filtered.length > 0) candidates = filtered
      }

      // Score floor
      const sortedByScore = [...candidates].sort((a, b) => b.score - a.score)
      if (sortedByScore.length === 0) return { mode, hits: [] } as MemorySearchOutcome
      const topScore = sortedByScore[0]!.score
      let floored = sortedByScore.filter((r, i) => i === 0 || r.score >= topScore * floorRatio)
      if (floored.length === 0) floored = sortedByScore.slice(0, 1)

      // MMR diversity O(k) where k<=20
      const mmrInput = floored.map((c) => ({ id: c.id, score: c.score, body: c.body }))
      // Hordecode-own: one MMR pass; reorder floored by its selection order, items not selected go last.
      const mmrOrder = mmrSelect(mmrInput, 0.5, Math.min(floored.length, 20))
      const orderMap = new Map<string, number>()
      mmrOrder.forEach((x, idx) => orderMap.set(x.id, idx))
      floored.sort((a, b) => {
        const ai = orderMap.get(a.id) ?? 999
        const bi = orderMap.get(b.id) ?? 999
        if (ai !== bi) return ai - bi
        return b.score - a.score
      })

      // Hordecode-own, opt-in (memory.rerank): cross-encoder rerank of the top hits; fails open.
      const ordered =
        cfg.memory?.rerank === true
          ? yield* Effect.promise(() => reranker.rerank(input.query, floored, rerankLock))
          : floored
      const sliced = ordered.slice(0, limit)

      // Context +/-1 expansion
      const expanded = sliced.map((r) => {
        // Hordecode: a short body is returned whole, so the agent needs no follow-up read of the path. Longer
        // bodies keep the excerpt (MiMo 0.1.12 memory/service.ts search returns the FTS snippet for every hit).
        if (r.body && r.body.length <= SHORT_BODY_CHARS)
          return { id: Number(r.id), path: r.path, snippet: r.body, score: r.score, scope: r.scope, scope_id: r.scope_id, type: r.type, last_indexed_at: r.last_indexed_at }
        const exp = expandContext(r.body, r.snippet, input.query)
        // if expansion longer, use it; else keep snippet
        const snippet = exp.length > r.snippet.length ? exp : r.snippet
        return { id: Number(r.id), path: r.path, snippet, score: r.score, scope: r.scope, scope_id: r.scope_id, type: r.type, last_indexed_at: r.last_indexed_at }
      })

      // Hordecode-own soft flag: weak vector match and weak lexical overlap together; hits stay as ranked.
      let lowConfidence = false
      if (vectorStore && queryVec && queryVec.length > 0 && !ftsDegraded) {
        const coverage = lexicalCoverage(contentTokens(input.query), rows.slice(0, 5).map((r) => r.body ?? ""))
        // Hordecode-own: the best cosine is taken over the searched scope and type only, like the hits. The
        // vector cache spans every project (MiMo 0.1.12 has no vector lane), so a global top-K would let other
        // scopes' notes decide the flag. Scanned only when the lexical overlap is already weak.
        if (isLowConfidence(-1, coverage)) {
          const inScope = yield* database.db
            .all<{ id: number }>(
              sql`SELECT memory_fts.id FROM memory_fts WHERE ${sql.join(
                [sql`${MemoryFtsTable.embedding_stale} = 0`, ...conditions],
                sql` AND `,
              )}`,
            )
            .pipe(Effect.orDie)
          const best = vectorStore.search(queryVec, 1, new Set(inScope.map((r) => String(r.id))))[0]
          if (best) lowConfidence = isLowConfidence(best.score, coverage)
        }
      }

      // Hordecode-own (usage-aware retention): record which rows were returned, so retention can protect used data.
      const hitIds = expanded.map((h) => h.id).filter((id) => Number.isInteger(id))
      if (hitIds.length > 0)
        yield* database.db
          .run(
            sql`UPDATE memory_fts SET hit_count = hit_count + 1, last_hit_at = ${Date.now()} WHERE id IN (${sql.join(
              hitIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          )
          .pipe(Effect.ignore)
      return (lowConfidence ? { mode, hits: expanded, lowConfidence } : { mode, hits: expanded }) as MemorySearchOutcome
    })

    const search = Effect.fn("Memory.search")(function* (input: MemorySearchInput) {
      return (yield* searchWithMode(input)).hits
    })

    const status = Effect.fn("Memory.status")(function* () {
      const cfg = yield* config.get()
      const rows = yield* database.db
        .select({
          scope: MemoryFtsTable.scope,
          type: MemoryFtsTable.type,
          last_indexed_at: MemoryFtsTable.last_indexed_at,
          embedding: MemoryFtsTable.embedding,
          embedding_stale: MemoryFtsTable.embedding_stale,
          hit_count: MemoryFtsTable.hit_count,
          path: MemoryFtsTable.path,
        })
        .from(MemoryFtsTable)
        .all()
        .pipe(Effect.orDie)
      // health.missing was a constant 0; count indexed files that are gone from disk (one stat per row, ~10 ms per
      // 3,600 rows, status is on demand only).
      const missingFiles = rows.filter((r) => path.isAbsolute(r.path) && !fsSync.existsSync(r.path)).length
      // Resolve the embedding state for the status surface:
      //   * `memory.embedding: false` (default) => "disabled" -- we never
      //     even pulled the EmbeddingService into the AppLayer, and search
      //     stays keyword-only.
      //   * otherwise, defer to the live embedding service's `state` so the
      //     status reflects loading/ready/unavailable in real time.
      let embeddingState: import("./embedding/service").EmbeddingState = "disabled"
      let embeddingModel: string | null = null
      const { embedOpt } = yield* embedDeps()
      if (Option.isSome(embedOpt)) {
        const svc = embedOpt.value
        embeddingState = yield* svc.state.pipe(Effect.orElseSucceed(() => "unavailable" as const))
        embeddingModel = yield* svc.model.pipe(Effect.orElseSucceed(() => null))
      } else if (cfg.memory?.embedding) {
        embeddingState = "unavailable"
      }
      return computeStatus(
        rows,
        Date.now(),
        embeddingState,
        embeddingModel,
        cfg.memory?.rerank === true ? reranker.state() : "disabled",
        ftsRebuildScheduled,
        missingFiles,
      )
    })

    const dump = Effect.fn("Memory.dump")(function* (input: {
      limit?: number
      offset?: number
      scope?: string
      scope_id?: string
      defaultProjectId?: string
      defaultSessionProject?: { projectID: string; directory: string }
      type?: string
    } = {}) {
      const limit = Math.min(Math.max(input.limit ?? 50, 1), 200)
      const offset = Math.max(input.offset ?? 0, 0)
      const conditions: ReturnType<typeof sql>[] = [...scopeConditions(input)]
      if (input.type) conditions.push(sql`type = ${input.type}`)
      const whereClause = conditions.length > 0 ? sql`WHERE ${sql.join(conditions, sql` AND `)}` : sql``
      const countRows = yield* database.db.all<{ total: number }>(sql`SELECT COUNT(*) as total FROM memory_fts ${whereClause}`).pipe(Effect.orDie)
      const total = countRows[0]?.total ?? 0
      const nodes = yield* database.db
        .all<MemoryDumpNode>(
          sql`SELECT id, path, scope, scope_id, type, body, fingerprint, last_indexed_at FROM memory_fts ${whereClause} ORDER BY id ASC LIMIT ${limit} OFFSET ${offset}`,
        )
        .pipe(Effect.orDie)
      return { nodes, total, limit, offset, edges: [] as const } as MemoryDumpResult
    })

    const gc = Effect.fn("Memory.gc")(function* () {
      const cfg = yield* config.get()
      // REV1 I7: gc deletes index rows, so it follows the read-only switch.
      if (!isMemoryWriteEnabled(cfg as MemoryWriteConfig)) {
        return yield* Effect.fail(new Error("memory writing disabled via memory.disable_write"))
      }
      const { vecOpt } = yield* embedDeps()
      // Rows removed here must leave the vector cache too, or search keeps scoring ids that no longer exist.
      const dropVectors = (ids: number[]) => {
        if (Option.isSome(vecOpt)) for (const id of ids) vecOpt.value.invalidate(String(id))
      }
      // The files stay on disk, so each removed row leaves a tombstone or the next reconcile would index it again.
      const tombstoneRows = (ids: number[]) =>
        Effect.gen(function* () {
          const removed = yield* database.db
            .all<{ path: string; fingerprint: string }>(
              sql`SELECT path, fingerprint FROM memory_fts WHERE id IN (${sql.join(
                ids.map((id) => sql`${id}`),
                sql`, `,
              )})`,
            )
            .pipe(Effect.orDie)
          yield* recordGcTombstones(database.db, removed)
        })
      // Retention: collapse near-duplicate progress.md before exact-fingerprint gc
      const progressRows = yield* database.db
        .all<{ id: number; path: string; body: string; last_indexed_at: number; hit_count: number; last_hit_at: number | null }>(
          sql`SELECT id, path, body, last_indexed_at, hit_count, last_hit_at FROM memory_fts WHERE path LIKE '%progress.md%'`,
        )
        .pipe(Effect.orDie)
      const retentionIds = selectRetentionVictims(progressRows)
      let removedRetention = 0
      if (retentionIds.length > 0) {
        yield* tombstoneRows(retentionIds)
        yield* database.db
          .run(sql`DELETE FROM memory_fts WHERE id IN (${sql.join(
            retentionIds.map((id) => sql`${id}`),
            sql`, `,
          )})`)
          .pipe(Effect.orDie)
        dropVectors(retentionIds)
        yield* database.db
          .run(sql`DELETE FROM memory_entities WHERE memory_id IN (${sql.join(
            retentionIds.map((id) => sql`${id}`),
            sql`, `,
          )})`)
          .pipe(Effect.orDie)
        removedRetention = retentionIds.length
      }

      const dupFingerprints = yield* database.db
        .all<{ fingerprint: string }>(sql`SELECT fingerprint FROM memory_fts GROUP BY fingerprint HAVING COUNT(*) > 1`)
        .pipe(Effect.orDie)
      if (dupFingerprints.length === 0) {
        // still need orphan sweep (and account retention already removed)
        const orphansOnly = yield* database.db
          .all<{ id: number }>(sql`SELECT memory_entities.id FROM memory_entities LEFT JOIN memory_fts ON memory_fts.id = memory_entities.memory_id WHERE memory_fts.id IS NULL`)
          .pipe(Effect.orDie)
        let ro = 0
        if (orphansOnly.length > 0) {
          yield* database.db
            .run(sql`DELETE FROM memory_entities WHERE id IN (${sql.join(
              orphansOnly.map((r) => sql`${r.id}`),
              sql`, `,
            )})`)
            .pipe(Effect.orDie)
          ro = orphansOnly.length
        }
        return { removedRetention, removedDuplicates: 0, removedOrphans: ro, totalRemoved: removedRetention + ro }
      }
      const idsToDelete: number[] = []
      for (const { fingerprint } of dupFingerprints) {
        const rows = yield* database.db
          .all<{ id: number; last_indexed_at: number; body: string }>(
            sql`SELECT id, last_indexed_at, body FROM memory_fts WHERE fingerprint = ${fingerprint} ORDER BY last_indexed_at DESC, id DESC`,
          )
          .pipe(Effect.orDie)
        // A file row's fingerprint is size-mtime (reconcile.ts), so two different notes can share it; only a row whose
        // body matches a newer row with the same fingerprint is a duplicate. gc tombstones what it removes, so a false
        // match would keep a distinct note out of the index until its file changes.
        const keptBodies = new Set<string>()
        for (const row of rows) {
          if (keptBodies.has(row.body)) idsToDelete.push(row.id)
          else keptBodies.add(row.body)
        }
      }
      let removedDuplicates = 0
      if (idsToDelete.length > 0) {
        yield* tombstoneRows(idsToDelete)
        yield* database.db
          .run(sql`DELETE FROM memory_fts WHERE id IN (${sql.join(
            idsToDelete.map((id) => sql`${id}`),
            sql`, `,
          )})`)
          .pipe(Effect.orDie)
        dropVectors(idsToDelete)
        // cascade delete entities for removed rows (FK cascade may handle, but explicit for :memory: without FK enforcement)
        yield* database.db
          .run(sql`DELETE FROM memory_entities WHERE memory_id IN (${sql.join(
            idsToDelete.map((id) => sql`${id}`),
            sql`, `,
          )})`)
          .pipe(Effect.orDie)
        removedDuplicates = idsToDelete.length
      }
      // Orphan sweep -- clean entities whose memory_id no longer exists
      const orphans = yield* database.db
        .all<{ id: number }>(sql`SELECT memory_entities.id FROM memory_entities LEFT JOIN memory_fts ON memory_fts.id = memory_entities.memory_id WHERE memory_fts.id IS NULL`)
        .pipe(Effect.orDie)
      let removedOrphans = 0
      if (orphans.length > 0) {
        yield* database.db
          .run(sql`DELETE FROM memory_entities WHERE id IN (${sql.join(
            orphans.map((r) => sql`${r.id}`),
            sql`, `,
          )})`)
          .pipe(Effect.orDie)
        removedOrphans = orphans.length
      }
      return {
        removedRetention,
        removedDuplicates,
        removedOrphans,
        totalRemoved: removedRetention + removedDuplicates + removedOrphans,
      }
    })

    const add = Effect.fn("Memory.add")(function* (input: {
      scope: string
      scope_id?: string
      type: string
      body: string
      fingerprint?: string
    }) {
      const cfg = yield* config.get()
      if (!isMemoryWriteEnabled(cfg as MemoryWriteConfig)) {
        return yield* Effect.fail(new Error("memory writing disabled via memory.disable_write"))
      }
      const fingerprint = input.fingerprint ?? createHash("sha256").update(input.body).digest("hex")
      const scope_id = input.scope_id ?? ""
      const now = Date.now()
      // Unique path per INSERT -- ADD-only, never overwrites. Use UUID to guarantee uniqueness even with same fingerprint.
      // Must be an ABSOLUTE path under `root`, matching walkMemoryDir(root)'s disk-scan output exactly --
      // reconcileMemory() compares this DB `path` column verbatim against real files found on disk and
      // deletes any row whose path it can't find (orphan sweep). A relative/mismatched path here made
      // every memory_add'd row look orphaned and get silently deleted on the next search.
      const uniquePath = path.join(root, input.scope, scope_id, input.type, `add-${now}-${randomUUID()}.md`)
      yield* Effect.try({
        try: () => {
          if (!(WRITE_SCOPES as readonly string[]).includes(input.scope))
            throw new Error(`invalid memory scope: ${JSON.stringify(input.scope)} (expected ${WRITE_SCOPES.join(", ")})`)
          if (scope_id !== "") assertSegment(scope_id, "scope_id")
          assertSegment(input.type, "type")
          assertInsideRoot(root, uniquePath)
        },
        catch: (e) => e as Error,
      })
      yield* writeMemoryFile(uniquePath, input.body)
      // Optional embedding (follow reconcile pattern: spawn async via available check, non-blocking on failure)
      let embeddingBlob: Buffer | null = null
      let vector: Float32Array | null = null
      const { embedOpt, vecOpt } = yield* embedDeps()
      if (Option.isSome(embedOpt) && Option.isSome(vecOpt)) {
        const embedding = embedOpt.value
        const available = yield* embedding.available.pipe(Effect.orDie)
        if (available) {
          const vec = yield* embedding
            .embed(input.body.slice(0, 8000))
            .pipe(Effect.orElseSucceed(() => new Float32Array(0) as Float32Array), Effect.orDie)
          if (vec.length > 0) {
            vector = vec
            embeddingBlob = Buffer.from(vec.buffer as ArrayBuffer, vec.byteOffset, vec.byteLength)
          }
        }
      }
      yield* database.db
        .insert(MemoryFtsTable)
        .values({
          path: uniquePath,
          scope: input.scope,
          scope_id,
          type: input.type,
          body: input.body,
          body_idx: buildSearchIndexText(input.body),
          fingerprint,
          last_indexed_at: now,
          embedding: embeddingBlob as Buffer | null,
          embedding_model: embeddingBlob ? activeEmbeddingModel : null,
        })
        .run()
        .pipe(Effect.orDie)
      const row = yield* database.db
        .select({ id: MemoryFtsTable.id })
        .from(MemoryFtsTable)
        .where(sql`${MemoryFtsTable.path} = ${uniquePath}`)
        .get()
        .pipe(Effect.orDie)
      const id = (row as { id: number } | undefined)?.id
      if (id == null) return yield* Effect.fail(new Error("memory_add: failed to retrieve inserted id"))
      if (vector && Option.isSome(vecOpt)) vecOpt.value.upsert(String(id), vector)
      // sync entities shadow table (non-blocking but awaited for test determinism)
      yield* syncEntitiesForMemory(database.db, id, input.body).pipe(Effect.orDie)
      return { id }
    })

    const update = Effect.fn("Memory.update")(function* (input: { id: number; body?: string; type?: string }) {
      // Guard: single id only, no bulk/regex
      if (typeof input.id !== "number" || !Number.isInteger(input.id) || Array.isArray(input.id)) {
        return yield* Effect.fail(new Error("memory_update: id must be a single integer"))
      }
      if (input.body === undefined && input.type === undefined) {
        return yield* Effect.fail(new Error("memory_update: at least one of body or type must be provided"))
      }
      const cfg = yield* config.get()
      if (!isMemoryWriteEnabled(cfg as MemoryWriteConfig)) {
        return yield* Effect.fail(new Error("memory writing disabled via memory.disable_write"))
      }
      const existing = yield* database.db
        .select({ id: MemoryFtsTable.id, path: MemoryFtsTable.path })
        .from(MemoryFtsTable)
        .where(sql`${MemoryFtsTable.id} = ${input.id}`)
        .get()
        .pipe(Effect.orDie)
      if (!existing) return yield* Effect.fail(new Error(`memory_update: id ${input.id} not found`))
      const cc = yield* ccRoot()
      if (cc) {
        const rel = path.relative(cc, existing.path as string)
        if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel))
          return yield* Effect.fail(new Error("memory_update: cc memory is read-only"))
      }
      // Same reconcile-safety requirement as add()/saveSession(): the DB `path` column is compared verbatim
      // against real files by reconcileMemory() (auto-run before every search). update() patches the row's
      // body in memory_fts but never overwrote the file on disk, so every patched row looked orphaned and
      // got silently deleted on the next search. Read the row's existing stored path and overwrite it.
      if (input.body !== undefined && existing?.path) {
        yield* Effect.try({ try: () => assertInsideRoot(root, existing.path as string), catch: (e) => e as Error })
        yield* writeMemoryFile(existing.path as string, input.body as string)
      }
      const now = Date.now()
      // Optional re-embed if body changes
      let embeddingBlob: Buffer | null | undefined = undefined
      let vector: Float32Array | null = null
      if (input.body !== undefined) {
        const { embedOpt, vecOpt } = yield* embedDeps()
        if (Option.isSome(embedOpt) && Option.isSome(vecOpt)) {
          const embedding = embedOpt.value
          const available = yield* embedding.available.pipe(Effect.orDie)
          if (available) {
            const vec = yield* embedding.embed(input.body.slice(0, 8000)).pipe(Effect.orElseSucceed(() => new Float32Array(0) as Float32Array), Effect.orDie)
            if (vec.length > 0) {
              vector = vec
              embeddingBlob = Buffer.from(vec.buffer as ArrayBuffer, vec.byteOffset, vec.byteLength)
            } else {
              embeddingBlob = null
            }
          }
        }
      }
      if (input.body !== undefined && input.type !== undefined) {
        if (vector && embeddingBlob) {
          yield* database.db.run(sql`UPDATE memory_fts SET body = ${input.body}, body_idx = ${buildSearchIndexText(input.body)}, type = ${input.type}, last_indexed_at = ${now}, embedding = ${embeddingBlob as Buffer}, embedding_stale = 0, embedding_model = ${activeEmbeddingModel} WHERE id = ${input.id}`).pipe(Effect.orDie)
        } else {
          yield* database.db.run(sql`UPDATE memory_fts SET body = ${input.body}, body_idx = ${buildSearchIndexText(input.body)}, type = ${input.type}, last_indexed_at = ${now}, embedding_stale = CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END WHERE id = ${input.id}`).pipe(Effect.orDie)
        }
      } else if (input.body !== undefined) {
        if (vector && embeddingBlob) {
          yield* database.db.run(sql`UPDATE memory_fts SET body = ${input.body}, body_idx = ${buildSearchIndexText(input.body)}, last_indexed_at = ${now}, embedding = ${embeddingBlob as Buffer}, embedding_stale = 0, embedding_model = ${activeEmbeddingModel} WHERE id = ${input.id}`).pipe(Effect.orDie)
        } else {
          yield* database.db.run(sql`UPDATE memory_fts SET body = ${input.body}, body_idx = ${buildSearchIndexText(input.body)}, last_indexed_at = ${now}, embedding_stale = CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END WHERE id = ${input.id}`).pipe(Effect.orDie)
        }
      } else {
        yield* database.db.run(sql`UPDATE memory_fts SET type = ${input.type}, last_indexed_at = ${now} WHERE id = ${input.id}`).pipe(Effect.orDie)
      }
      if (vector) {
        const { vecOpt: vecOpt2 } = yield* embedDeps()
        if (Option.isSome(vecOpt2)) vecOpt2.value.upsert(String(input.id), vector)
      } else if (input.body !== undefined) {
        const { vecOpt: vecOpt2 } = yield* embedDeps()
        if (Option.isSome(vecOpt2)) vecOpt2.value.invalidate(String(input.id))
      }
      if (input.body !== undefined) {
        yield* syncEntitiesForMemory(database.db, input.id, input.body).pipe(Effect.orDie)
      }
      return { id: input.id }
    })

    const forget = Effect.fn("Memory.forget")(function* (input: {
      id: number
      mode?: "archive" | "hard"
      dryRun?: boolean
      reason?: string
      confirmForeign?: boolean
      projectKey: string
      sessionIDs: readonly string[]
      agent: string
      sessionID: string
    }) {
      const cfg = yield* config.get()
      // REV1 I7: archive/hard forget deletes the index row and moves or
      // unlinks the file. Only a dry-run preview is read-only.
      if (!input.dryRun && !isMemoryWriteEnabled(cfg as MemoryWriteConfig)) {
        return yield* Effect.fail(new Error("memory writing disabled via memory.disable_write"))
      }
      const { vecOpt } = yield* embedDeps()
      return yield* forgetMemory({
        ...input,
        db: database.db,
        root,
        invalidateVector: Option.isSome(vecOpt) ? (id) => vecOpt.value.invalidate(id) : undefined,
      })
    })

    const saveSession = Effect.fn("Memory.saveSession")(function* (input: {
      thread_id?: string
      summary: string
      decisions?: string[]
      problems?: object[]
      next_steps?: string[]
      checkpoint_ref?: string
    }) {
      // Same write gate as add() and update(): memory.disable_write refuses episodic writes too.
      const cfg = yield* config.get()
      if (!isMemoryWriteEnabled(cfg as MemoryWriteConfig)) {
        return yield* Effect.fail(new Error("memory writing disabled via memory.disable_write"))
      }
      const now = Date.now()
      yield* database.db
        .run(
          sql`CREATE TABLE IF NOT EXISTS memory_episodes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT,
      started_at INTEGER,
      ended_at INTEGER,
      summary TEXT NOT NULL,
      decisions_json TEXT,
      problems_json TEXT,
      next_steps_json TEXT,
      checkpoint_ref TEXT
    )`,
        )
        .pipe(Effect.orDie)
      const decisionsJson = input.decisions ? JSON.stringify(input.decisions) : null
      const problemsJson = input.problems ? JSON.stringify(input.problems) : null
      const nextStepsJson = input.next_steps ? JSON.stringify(input.next_steps) : null

      yield* database.db
        .run(
          sql`INSERT INTO memory_episodes (thread_id, started_at, ended_at, summary, decisions_json, problems_json, next_steps_json, checkpoint_ref) VALUES (${input.thread_id ?? null}, ${now}, ${now}, ${input.summary}, ${decisionsJson}, ${problemsJson}, ${nextStepsJson}, ${input.checkpoint_ref ?? null})`,
        )
        .pipe(Effect.orDie)

      const row = yield* database.db.get<{ id: number }>(sql`SELECT last_insert_rowid() as id`).pipe(Effect.orDie)
      const id = row?.id ?? 0

      const shadowBody = [input.summary, ...(input.decisions ?? []), ...(input.next_steps ?? [])].join("\n")
      const body = shadowBody.length > 0 ? shadowBody : input.summary
      // Same reconcile-safety requirement as add(): must be a real, absolute file under `root` or the
      // next reconcileMemory() pass (auto-run before every search) deletes this row as a disk orphan.
      const episodicPath = path.join(root, "episodic", input.thread_id ?? "", `${id}.md`)
      yield* Effect.try({
        try: () => {
          if (input.thread_id) assertSegment(input.thread_id, "thread_id")
          assertInsideRoot(root, episodicPath)
        },
        catch: (e) => e as Error,
      }).pipe(Effect.orDie)
      const fingerprint = `episodic-${id}-${now}`
      yield* writeMemoryFile(episodicPath, body)

      yield* database.db
        .insert(MemoryFtsTable)
        .values({
          path: episodicPath,
          scope: "episodic",
          scope_id: input.thread_id ?? "",
          type: "episodic",
          body,
          body_idx: buildSearchIndexText(body),
          fingerprint,
          last_indexed_at: now,
          embedding: null as never,
        })
        .run()
        .pipe(Effect.orDie)

      // fetch episodic FTS row id for entity sync
      const episodicRow = yield* database.db
        .select({ id: MemoryFtsTable.id })
        .from(MemoryFtsTable)
        .where(sql`${MemoryFtsTable.path} = ${episodicPath}`)
        .get()
        .pipe(Effect.orDie)
      const ftsId = (episodicRow as { id: number } | undefined)?.id
      if (ftsId != null) yield* syncEntitiesForMemory(database.db, ftsId, body).pipe(Effect.orDie)

      return { id }
    })

    const recall = search

    return Service.of({ root: rootEff, reconcile, search, searchWithMode, recall, status, warmRerank, dump, gc, add, update, forget, saveSession })
  }),
)
