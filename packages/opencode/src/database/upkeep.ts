import { Config } from "@/config/config"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseUpkeep } from "@opencode-ai/core/database/upkeep"
import { ColdStorage } from "@opencode-ai/core/database/cold"
import { HistoryLatency } from "@opencode-ai/core/history/latency"
// Database upkeep notices.
import { Notice } from "@opencode-ai/core/notice"
import { Log } from "@opencode-ai/core/util"
import { Duration, Effect, Schedule } from "effect"

const log = Log.create({ service: "db.upkeep" })
const INTERVAL = Duration.seconds(60)
export const STARTUP_GRACE_MS = 2 * 60 * 1000

let started = false

// Test seam for notice tests.
export function resetStartedForTest() {
  started = false
}

export function inStartupGrace(startedAt: number, now = Date.now()) {
  return now - startedAt < STARTUP_GRACE_MS
}

// One scheduler per process. The DB lease makes it one runner per data home
// even when several processes start this at once. No cycle runs in the first
// two minutes after start; after that, every attempt still waits for the idle
// window.
// Optional notice and start time for tests.
// `global`: read only the global config (headless serve has no instance yet).
export function start(
  config: Config.Interface,
  database: Database.Interface,
  notice?: Notice.Interface,
  options?: { startedAt?: number; global?: boolean },
) {
  if (started) return Effect.void
  if (process.env.NODE_ENV === "test") return Effect.void
  if ((process.env.HORDECODE_DB_UPKEEP ?? process.env.OPENCODE_DB_UPKEEP) === "0") return Effect.void
  started = true
  const startedAt = options?.startedAt ?? Date.now()
  const getConfig = options?.global ? () => config.getGlobal() : () => config.get()
  // Gate upkeep notices on config.notices.
  const notify = (kind: "note" | "recovered", message: string) =>
    Effect.gen(function* () {
      if (!notice) return
      const enabled = yield* getConfig().pipe(
        Effect.map((cfg) => cfg.notices !== false),
        Effect.catchCause(() => Effect.succeed(true)),
      )
      const emit =
        kind === "note"
          ? notice.note("db.upkeep", { enabled, message })
          : notice.recovered("db.upkeep", { enabled, message })
      yield* emit.pipe(Effect.ignore)
    })
  return Effect.gen(function* () {
    const policy = DatabaseUpkeep.fromConfig((yield* getConfig()).db)
    if (!policy.enabled) {
      yield* Effect.logDebug("db upkeep disabled by config")
      return
    }
    const filename = Database.path()
    const cycle = Effect.gen(function* () {
      if (inStartupGrace(startedAt)) return
      const state = yield* DatabaseUpkeep.idle(database.db, policy.options.idleMs)
      if (!state.idle) return
      // Fork addition: upstream opencode v1.19.6 has no archive tiers. Runs first in the
      // same idle tick under its own lease, so the reclaim pass below returns the pages.
      const archived = yield* archiveTick(filename, getConfig, notice, policy.options.cycleBudgetMs)
      if (archived === "paused") return
      const result = yield* DatabaseUpkeep.runCycle(database.db, { filename, options: policy.options })
      if (result.status === "skipped") {
        yield* Effect.logDebug("db upkeep idle", { reason: result.reason })
        return
      }
      yield* Effect.logInfo("db upkeep cycle", {
        status: result.status,
        rowsRemoved: result.rowsRemoved,
        // Upstream opencode v1.19.6 and MiMo v0.1.11 have no retention or archive.
        archivedRows: result.retention?.rowsArchived ?? 0,
        retentionRemoved: result.retention?.rowsRemoved ?? 0,
        archivePruned: result.archivePruned ?? 0,
        archiveFile: result.retention?.archiveFile,
        archiveBytes: result.retention?.archiveBytesAfter,
        batches: result.batches,
        maxBatchMs: result.maxBatchMs,
        maxStatementMs: result.maxStatementMs,
        durationMs: result.durationMs,
        bytesBefore: result.bytesBefore,
        bytesAfter: result.bytesAfter,
        seqMismatch: result.seqMismatch,
        vacuum: result.vacuum?.ran ?? false,
        reclaim: result.reclaim
          ? { status: result.reclaim.status, reason: result.reclaim.reason, batches: result.reclaim.batches, pagesFreed: result.reclaim.pagesFreed, bytesFreed: result.reclaim.bytesFreed, maxBatchMs: result.reclaim.maxBatchMs, durationMs: result.reclaim.durationMs, freelistAfter: result.reclaim.freelistAfter }
          : undefined,
      })
    }).pipe(
      // Report upkeep cycle failure and recovery.
      Effect.tap(() => notify("recovered", "Database upkeep recovered")),
      Effect.catchCause((cause) =>
        notify("note", "Database upkeep cycle failed").pipe(
          Effect.andThen(Effect.sync(() => log.warn("db upkeep cycle failed", { cause: String(cause) }))),
        ),
      ),
    )
    yield* cycle.pipe(Effect.repeat(Schedule.spaced(INTERVAL)), Effect.forkDetach)
  }).pipe(
    // Report upkeep start failure.
    Effect.catchCause((cause) =>
      notify("note", "Database upkeep did not start").pipe(
        Effect.andThen(Effect.sync(() => log.warn("db upkeep did not start", { cause: String(cause) }))),
      ),
    ),
  )
}

const MB = 1024 * 1024
const WEEK_MS = 7 * 24 * 60 * 60 * 1000
// Note keys currently raised in this process (log edge trigger).
const noted = new Set<string>()

// One archive pass: disk guard, budget note, automatic backup, cold move,
// month seal. Every pass that did work writes one db_upkeep_log row and one info
// note; errors raise one warning per streak (edge-triggered keys).
function archiveTick(
  filename: string,
  getConfig: () => ReturnType<Config.Interface["get"]>,
  notice: Notice.Interface | undefined,
  cycleBudgetMs: number,
) {
  return Effect.gen(function* () {
    const cfg = yield* getConfig()
    const coldPolicy = ColdStorage.fromConfig({ ...cfg.db, cycle_budget_ms: cycleBudgetMs })
    const options = coldPolicy.options
    const enabled = cfg.notices !== false && coldPolicy.notice
    // Every note also goes to the log once per streak (edge-triggered like the notices),
    // so a headless serve (no notice service) still records budget, disk and backup states.
    const note = (key: string, message: string, variant: "info" | "warning" = "info") =>
      Effect.suspend(() => {
        const first = !noted.has(key)
        noted.add(key)
        if (!first) return Effect.void
        return variant === "warning" ? Effect.logWarning(message, { key }) : Effect.logInfo(message, { key })
      }).pipe(Effect.andThen(notice ? notice.note(key, { enabled, variant, message }).pipe(Effect.ignore) : Effect.void))
    const recovered = (key: string, message: string) =>
      Effect.sync(() => noted.delete(key)).pipe(
        Effect.andThen(notice ? notice.recovered(key, { enabled, message }).pipe(Effect.ignore) : Effect.void),
      )

    // Decompressed sealed-month cache is derived data: evict before the disk guard so a
    // full disk gets the space back. One log line per pass that removed something.
    const evicted = ColdStorage.evictCache(filename, { cap: ColdStorage.cacheCap(filename, options.budgetBytes) })
    if (evicted.removed.length)
      yield* Effect.logInfo("db archive cache evicted", {
        files: evicted.removed.length,
        freedMB: Math.round(evicted.bytesFreed / MB),
        keptMB: Math.round(evicted.bytesKept / MB),
        capMB: Math.round(evicted.cap / MB),
      })

    // D6 disk guard: below min_free_bytes no upkeep write runs at all.
    const free = ColdStorage.freeDiskBytes(filename)
    if (options.minFreeBytes > 0 && free > 0 && free < options.minFreeBytes) {
      yield* Effect.logWarning("db upkeep paused: free disk below guard", { free, guard: options.minFreeBytes })
      yield* note(
        "db.disk",
        `Database upkeep paused: ${(free / MB).toFixed(0)} MB free disk (guard ${(options.minFreeBytes / MB).toFixed(0)} MB); see \`horde db status\``,
        "warning",
      )
      return "paused" as const
    }
    yield* recovered("db.disk", "Database upkeep resumed: free disk above the guard")

    // D1 budget: info note at 80%, moves pause at 100% (runCycle skips).
    const spent = ColdStorage.budget(filename, options.budgetBytes)
    if (spent.ratio >= 0.8)
      yield* note(
        "db.budget",
        `Database archive uses ${(spent.used / MB).toFixed(0)} of ${(spent.budget / MB).toFixed(0)} MB (${(spent.ratio * 100).toFixed(0)}%)${spent.ratio >= 1 ? "; cold moves paused" : ""}; see \`horde db status\``,
      )
    else yield* recovered("db.budget", "Database archive back under 80% of its budget")

    const hot = DatabaseUpkeep.bytes(filename).main
    if (options.hotHardBytes > 0 && hot >= options.hotHardBytes)
      yield* note(
        "db.hot.hard",
        `Live database is ${(hot / MB).toFixed(0)} MB (hard limit ${(options.hotHardBytes / MB).toFixed(0)} MB); see \`horde db status\``,
        "warning",
      )
    else yield* recovered("db.hot.hard", "Live database back under its hard size limit")

    if (options.afterDays <= 0) return "idle" as const
    const now = Date.now()

    // D3 automatic verified backup, in the archive worker.
    const runBackup = (reason: string) =>
      Effect.gen(function* () {
        const status = DatabaseUpkeep.bytes(filename)
        const need = status.main * 1.2 + GB
        if (free > 0 && free < need) {
          yield* note(
            "db.backup.disk",
            `Database backup skipped: ${(free / MB).toFixed(0)} MB free, ${(need / MB).toFixed(0)} MB needed (${reason})`,
            "warning",
          )
          return false
        }
        const started = Date.now()
        const backup = yield* Effect.tryPromise(() => ColdStorage.backupAuto(filename, { keep: coldPolicy.backupKeep })).pipe(
          Effect.map((value) => ({ ok: true as const, value })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error: String(error) })),
        )
        const durationMs = Date.now() - started
        if (!backup.ok) {
          ColdStorage.logPass(filename, { kind: "backup", status: "error", durationMs, detail: { reason, error: backup.error } })
          yield* note("db.backup.error", `Database backup failed: ${backup.error}`, "warning")
          return false
        }
        ColdStorage.logPass(filename, {
          kind: "backup",
          status: "ok",
          bytes: backup.value.entry.bytes,
          durationMs,
          detail: { reason, file: backup.value.entry.file, rawBytes: backup.value.entry.rawBytes, removed: backup.value.removed },
        })
        yield* Effect.logInfo("db backup", { reason, file: backup.value.entry.file, bytes: backup.value.entry.bytes, durationMs })
        yield* recovered("db.backup.error", "Database backup recovered")
        yield* note(
          `db.backup.${started}`,
          `Database backup verified: ${backup.value.entry.file}, ${(backup.value.entry.bytes / MB).toFixed(1)} MB (${reason})`,
        )
        return true
      })
    if (coldPolicy.backupAuto) {
      const reason = backupReason(filename, options, coldPolicy.sealAfterDays, now)
      if (reason) yield* runBackup(reason)
    }

    const cold = yield* Effect.promise(() =>
      ColdStorage.runCycle({ filename, options: { ...options, historyP95: HistoryLatency.p95() } }),
    )
    if (cold.status === "skipped") {
      yield* Effect.logDebug("db cold storage idle", { reason: cold.reason })
      // A trigger holds and the first move waits for a backup: write it now; the move
      // runs at the next idle tick.
      if (cold.reason?.includes("no verified backup")) {
        if (coldPolicy.backupAuto) yield* runBackup("before the first cold move")
        else yield* note("db.cold.backup", "Idle sessions are ready for the archive; run `horde db backup` once to start it")
      }
    } else {
      ColdStorage.logPass(filename, {
        kind: "cold",
        status: cold.status,
        rows: cold.rowsMoved + cold.historyRowsMoved,
        bytes: cold.bytesMoved,
        durationMs: cold.durationMs,
        maxBatchMs: cold.maxBatchMs,
        detail: {
          trigger: cold.trigger,
          sessionsMoved: cold.sessionsMoved,
          sessionsResumed: cold.sessionsResumed,
          sessionsAborted: cold.sessionsAborted,
          historyRowsMoved: cold.historyRowsMoved,
          eligibleSessions: cold.eligibleSessions,
          errors: cold.errors.slice(0, 5),
        },
      })
      yield* Effect.logInfo("db cold storage cycle", {
        status: cold.status,
        trigger: cold.trigger,
        reason: cold.reason,
        sessionsMoved: cold.sessionsMoved,
        sessionsResumed: cold.sessionsResumed,
        sessionsAborted: cold.sessionsAborted,
        rowsMoved: cold.rowsMoved,
        historyRowsMoved: cold.historyRowsMoved,
        bytesMoved: cold.bytesMoved,
        batches: cold.batches,
        maxBatchMs: cold.maxBatchMs,
        durationMs: cold.durationMs,
        eligibleSessions: cold.eligibleSessions,
        files: cold.files,
        errors: cold.errors,
      })
      if (cold.status === "error")
        yield* note("db.cold.error", `Database cold storage stopped: ${cold.errors[0] ?? cold.reason ?? "error"}`, "warning")
      else {
        yield* recovered("db.cold.error", "Database cold storage recovered")
        if (cold.sessionsMoved > 0)
          yield* note(
            `db.cold.moved.${Date.now()}`,
            `Database archive moved ${cold.sessionsMoved} idle session(s), ${(cold.bytesMoved / MB).toFixed(1)} MB (${cold.trigger ?? "resume"}); history search and memory search still find them, opening one restores it`,
          )
      }
    }

    // Month seal: closed months only, never while a session of that file is in motion.
    const candidates = ColdStorage.sealCandidates(filename, options.afterDays, coldPolicy.sealAfterDays, now)
    if (candidates.length > 0) {
      const sealed = yield* Effect.promise(() =>
        ColdStorage.sealPass(filename, {
          afterDays: options.afterDays,
          sealAfterDays: coldPolicy.sealAfterDays,
          minFreeBytes: options.minFreeBytes,
          now,
        }),
      )
      if (sealed.status !== "skipped" || sealed.reason !== "no closed month") {
        ColdStorage.logPass(filename, {
          kind: "seal",
          status: sealed.status,
          bytes: sealed.sealed.reduce((total, item) => total + item.zstBytes, 0),
          durationMs: sealed.durationMs,
          detail: { sealed: sealed.sealed, reason: sealed.reason, errors: sealed.errors },
        })
        yield* Effect.logInfo("db archive seal", { status: sealed.status, reason: sealed.reason, sealed: sealed.sealed, errors: sealed.errors })
      }
      if (sealed.status === "error") yield* note("db.seal.error", `Database archive seal failed: ${sealed.errors[0]}`, "warning")
      else if (sealed.sealed.length) {
        yield* recovered("db.seal.error", "Database archive seal recovered")
        yield* note(
          `db.seal.${now}`,
          `Database archive sealed ${sealed.sealed.map((item) => `${item.file} ${(item.rawBytes / MB).toFixed(0)} -> ${(item.zstBytes / MB).toFixed(0)} MB`).join(", ")}`,
        )
      }
    }
    return "done" as const
  })
}

const GB = 1024 * MB

// D3 triggers (the first-move backup is asked for by the cold pass itself): before a month seal (a backup newer than the
// month's last move), and at each new GB step of the hot file at most weekly.
export function backupReason(filename: string, options: ColdStorage.Options, sealAfterDays: number, now: number) {
  const newest = ColdStorage.readBackupRecord(filename)
  const status = ColdStorage.status(filename)
  const seal = ColdStorage.sealCandidates(filename, options.afterDays, sealAfterDays, now)
  if (seal.some((item) => !newest || newest.at < item.newestMove)) return "before a month seal"
  if (!newest) return undefined
  const entry = status.backups[0]
  const hot = DatabaseUpkeep.bytes(filename).main
  const lastHot = entry?.hotBytes ?? 0
  if (Math.floor(hot / GB) > Math.floor(lastHot / GB) && now - newest.at >= WEEK_MS) return `hot file passed ${Math.floor(hot / GB)} GB`
  return undefined
}

export * as UpkeepScheduler from "./upkeep"
