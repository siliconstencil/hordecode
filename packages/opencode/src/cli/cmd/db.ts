import type { Argv } from "yargs"
import { spawn } from "child_process"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseUpkeep } from "@opencode-ai/core/database/upkeep"
import { ColdStorage } from "@opencode-ai/core/database/cold"
import path from "path"
import { Config } from "@/config/config"
import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { effectCmd, fail } from "../effect-cmd"

const QueryCommand = effectCmd({
  command: "$0 [query]",
  describe: "open an interactive sqlite3 shell or run a raw SQL query (sqlite3 dot-commands like .tables / .schema are NOT supported in the raw-SQL path; run without [query] for the interactive shell where they work)",
  instance: false,
  builder: (yargs: Argv) => {
    return yargs
      .positional("query", {
        type: "string",
        describe: "SQL query to execute",
      })
      .option("format", {
        type: "string",
        choices: ["json", "tsv"],
        default: "tsv",
        describe: "Output format",
      })
  },
  handler: Effect.fn("Cli.db.query")(function* (args: { query?: string; format: string }) {
    const query = args.query as string | undefined
    if (query) {
      const { db } = yield* Database.Service
      const result = yield* db.all<Record<string, unknown>>(sql.raw(query)).pipe(Effect.orDie)
      if (args.format === "json") console.log(JSON.stringify(result, null, 2))
      else if (result.length > 0) {
        const keys = Object.keys(result[0])
        console.log(keys.join("\t"))
        for (const row of result) console.log(keys.map((key) => row[key]).join("\t"))
      }
      return
    }
    const child = spawn("sqlite3", [Database.path()], {
      stdio: "inherit",
    })
    yield* Effect.promise(() => new Promise((resolve) => child.on("close", resolve)))
  }),
})

const PathCommand = effectCmd({
  command: "path",
  describe: "print the database path",
  instance: false,
  handler: Effect.fn("Cli.db.path")(function* () {
    console.log(Database.path())
  }),
})

// Fork addition: upstream v1.19.5 cli/cmd/db.ts has only query and path.
const StatusCommand = effectCmd({
  command: "status",
  describe: "read-only database health: sizes, pages, event rows and the last upkeep run",
  instance: false,
  builder: (yargs: Argv) =>
    yargs
      .option("json", { type: "boolean", default: false, describe: "machine-readable output" })
      .option("dbstat", { type: "boolean", default: false, describe: "include per-table bytes (slow on large files)" })
      .option("check", { type: "boolean", default: false, describe: "run PRAGMA quick_check on the live file (slow on large files)" })
      .option("estimate", {
        type: "boolean",
        default: false,
        describe: "count superseded rows with a fresh full scan (may take a minute)",
      }),
  handler: Effect.fn("Cli.db.status")(function* (args: { json: boolean; dbstat: boolean; estimate: boolean; check: boolean }) {
    const { db } = yield* Database.Service
    const config = yield* Config.Service
    const policy = DatabaseUpkeep.fromConfig((yield* config.getGlobal()).db)
    if (args.estimate) console.error("counting superseded rows (full scan; may take a minute)...")
    const status = yield* DatabaseUpkeep.status(db, Database.path(), policy.options.idleMs, Date.now(), args.estimate)
    const dbstat = args.dbstat
      ? yield* db
          .all<{ name: string; bytes: number }>(
            sql`SELECT name, SUM(pgsize) AS bytes FROM dbstat GROUP BY name ORDER BY bytes DESC LIMIT 25`,
          )
          .pipe(Effect.orElseSucceed(() => []))
      : undefined
    // Fork addition: upstream opencode v1.19.6 has no cold storage.
    const cold = ColdStorage.status(Database.path())
    const check = args.check
      ? yield* db.all<{ quick_check: string }>(sql`PRAGMA quick_check`).pipe(
          Effect.map((rows) => rows.map((row) => row.quick_check).join("; ")),
          Effect.catchCause((cause) => Effect.succeed(`error: ${String(cause)}`)),
        )
      : undefined
    if (args.json) {
      console.log(JSON.stringify({ ...status, dbstat, cold, ...(check === undefined ? {} : { quickCheck: check }) }, null, 2))
      return
    }
    const mb = (value: number) => `${(value / (1024 * 1024)).toFixed(1)} MB`
    console.log(`main ${mb(status.mainBytes)}  wal ${mb(status.walBytes)}  shm ${mb(status.shmBytes)}`)
    // Upstream opencode v1.19.6 has no archive; report the sibling archive size.
    console.log(`archive ${mb(status.archiveBytes)}${status.archiveFile ? `  ${status.archiveFile}` : ""}`)
    console.log(
      `pages ${status.pageCount} x ${status.pageSize}  free ${status.freelistPages} (${mb(status.freeBytes)}, ${status.freePercent.toFixed(1)}%)  auto_vacuum ${status.autoVacuumMode}  journal ${status.journalMode}`,
    )
    // Upstream opencode v1.19.6 cli/cmd/db.ts has no status command.
    if (status.autoVacuum === 0)
      console.log("run `hordecode db vacuum` once with Hordecode closed to enable automatic space reclaim")
    console.log(
      `events ${status.eventRows}  superseded (cached) ${status.estimatedSupersededRows === null ? "unknown" : status.estimatedSupersededRows}`,
    )
    if (status.estimate)
      console.log(
        `last cycle removed ${status.estimate.rowsRemoved ?? 0} of ${status.last?.estimatedRows ?? 0} found; ${status.estimate.remaining ?? 0} remaining (${new Date(status.estimate.at ?? 0).toISOString()})`,
      )
    else if (status.estimatedSupersededRows === null)
      console.log("no cached estimate; pass --estimate for a fresh full count (may take a minute)")
    if (status.freshEstimate !== undefined) console.log(`fresh superseded (full scan) ${status.freshEstimate}`)
    console.log(
      status.last
        ? `last upkeep ${new Date(status.last.at).toISOString()} ${status.last.status} ${status.last.durationMs ?? 0} ms, ${status.last.rowsRemoved ?? 0} rows${status.last.error ? ` (${status.last.error})` : ""}`
        : "last upkeep never",
    )
    if (status.last?.vacuumAt)
      console.log(
        `last vacuum ${new Date(status.last.vacuumAt).toISOString()} ${status.last.vacuumDurationMs ?? 0} ms`,
      )
    console.log(
      `vacuum recommended ${status.vacuumRecommended ? "yes" : "no"}  busy errors (this process) ${status.busyErrors}`,
    )
    console.log(status.lease ? `upkeep lease held by ${status.lease.owner} until ${new Date(status.lease.expiresAt).toISOString()}` : "upkeep lease free")
    const states = Object.entries(cold.sessions).map(([state, n]) => `${state} ${n}`).join(", ") || "none"
    const coldPolicy = ColdStorage.fromConfig((yield* config.getGlobal()).db)
    const spent = ColdStorage.budget(Database.path(), coldPolicy.options.budgetBytes)
    const free = ColdStorage.freeDiskBytes(Database.path())
    console.log(
      `tiers: hot ${mb(status.mainBytes)}  cold ${mb(cold.coldBytes)}  sealed ${mb(cold.sealedBytes)} in ${cold.files.length} file(s)  ${cold.dir}`,
    )
    console.log(
      `archive budget ${mb(spent.used)} of ${mb(spent.budget)} (${(spent.ratio * 100).toFixed(0)}%: cold ${mb(spent.cold)}, sealed ${mb(spent.sealed)}, cache ${mb(spent.cache)}, event archive ${mb(spent.archive)}, backups ${mb(spent.backups)})  free disk ${mb(free)}`,
    )
    console.log(
      `archived sessions: ${states}; ${cold.rows} part rows (${mb(cold.bytes)} of part data) and ${cold.historyRows} history rows out of the live file`,
    )
    console.log(
      cold.last
        ? `last cold storage ${new Date(cold.last.at).toISOString()} ${cold.last.status} ${cold.last.durationMs} ms, ${cold.last.sessionsMoved} sessions / ${cold.last.rowsMoved} rows moved, ${cold.last.remaining} eligible left${cold.last.error ? ` (${cold.last.error})` : ""}`
        : "last cold storage never",
    )
    const newest = cold.backups[0]
    console.log(
      newest
        ? `last backup ${newest.file} ${new Date(newest.at).toISOString()} (${((Date.now() - newest.at) / 86_400_000).toFixed(1)} d ago), verified ${newest.check}, ${mb(newest.bytes)} zstd; ${cold.backups.length} kept`
        : cold.backup
          ? `last backup ${cold.backup.path} ${new Date(cold.backup.at).toISOString()} check ${cold.backup.check}`
          : "last backup none (one runs automatically before the first move)",
    )
    if (cold.guard !== undefined && cold.guard > ColdStorage.BASE_VERSION)
      console.log(`downgrade guard on (schema marker ${cold.guard}): older binaries refuse this database; \`horde db restore all\` clears it`)
    for (const entry of cold.log.slice(0, 3))
      console.log(`log ${new Date(entry.at).toISOString()} ${entry.kind} ${entry.status} ${entry.rows} rows ${mb(entry.bytes)} ${entry.duration_ms} ms, max batch ${entry.max_batch_ms} ms`)
    const next = (() => {
      if (free < coldPolicy.options.minFreeBytes) return `paused: free disk below ${mb(coldPolicy.options.minFreeBytes)}`
      if (spent.used >= spent.budget) return "moves paused: archive budget reached; raise db.archive_budget_bytes or remove old backups"
      if (coldPolicy.options.afterDays <= 0) return "cold storage disabled (db.cold_after_days 0)"
      const sealable = ColdStorage.sealCandidates(Database.path(), coldPolicy.options.afterDays, coldPolicy.sealAfterDays)
      if (sealable.length) return `seal ${sealable.map((item) => path.basename(item.file)).join(", ")} at the next idle pass`
      const eligible = cold.last?.remaining ?? 0
      if (eligible > 0) return `move ${eligible} eligible session(s) when a trigger holds (hot >= ${mb(coldPolicy.options.hotSoftBytes)}, eligible >= ${mb(coldPolicy.options.minEligibleBytes)} or ${(coldPolicy.options.minEligibleRatio * 100).toFixed(0)}% of hot)`
      return "nothing due"
    })()
    console.log(`next action: ${next}`)
    if (check !== undefined) console.log(`quick_check ${check}`)
    if (dbstat?.length) for (const row of dbstat) console.log(`  ${row.name}\t${row.bytes}`)
  }),
})

// Fork addition: upstream v1.19.6 cli/cmd/db.ts has no vacuum command.
const VacuumCommand = effectCmd({
  command: "vacuum",
  describe: "rewrite the database to reclaim free pages and enable incremental auto_vacuum (blocks writers; needs 2x file size in free disk; run with Hordecode closed)",
  instance: false,
  builder: (yargs: Argv) =>
    yargs.option("force", { type: "boolean", default: false, describe: "run even while a turn is running" }),
  handler: Effect.fn("Cli.db.vacuum")(function* (args: { force: boolean }) {
    const { db } = yield* Database.Service
    const result = yield* DatabaseUpkeep.vacuum(db, { filename: Database.path(), force: args.force })
    if (!result.ran) return yield* fail(result.reason ?? "vacuum skipped")
    const mode = (value: number | undefined) => ["none", "full", "incremental"][value ?? 0] ?? "unknown"
    console.log(
      `auto_vacuum ${mode(result.autoVacuumBefore)} -> ${mode(result.autoVacuumAfter)}${result.autoVacuumBefore === 0 && result.autoVacuumAfter === 2 ? " (converted)" : ""}`,
    )
    console.log(
      `vacuum ${result.durationMs} ms: ${result.beforeBytes} -> ${result.afterBytes} bytes; free pages ${result.beforeFreePages} -> ${result.afterFreePages}; wal ${result.walBeforeBytes} -> ${result.walAfterBytes} bytes`,
    )
    const checkpoint = result.checkpoint
    if (checkpoint && !checkpoint.truncated) {
      console.log(
        `wal not truncated (busy ${checkpoint.busy}, log ${checkpoint.log} pages left in the wal): another session is reading the database, so the vacuumed pages stay in the wal and the main file does not shrink`,
      )
      console.log(
        `next step: run \`horde db vacuum\` again when sessions are idle, or run \`horde db "PRAGMA wal_checkpoint(TRUNCATE)"\` to truncate it now`,
      )
      return yield* fail("vacuum finished but the wal was not truncated", 1)
    }
  }),
})

// The db.min_free_bytes guard covers every upkeep write (config text), manual
// ones too: `db backup` and the pre-move backup of `db cold` wrote below it.
// There is no override flag for the guard; the message names the space needed
// and the key to lower. free <= 0 means unknown (statfs failed): do not refuse.
export function diskGuardRefusal(free: number, minFreeBytes: number): string | undefined {
  if (minFreeBytes <= 0 || free <= 0 || free >= minFreeBytes) return undefined
  const mbOf = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`
  return `disk guard: ${mbOf(free)} free disk is below db.min_free_bytes ${mbOf(minFreeBytes)}; free ${mbOf(minFreeBytes - free)} more or lower db.min_free_bytes, then retry`
}

// Fork addition: upstream opencode v1.19.6 has no cold storage commands.
const ColdCommand = effectCmd({
  command: "cold",
  describe: "move idle sessions' part rows to cold storage now (the idle upkeep does this on its own)",
  instance: false,
  builder: (yargs: Argv) =>
    yargs
      .option("dry", { type: "boolean", default: false, describe: "dry run: count what would move, write nothing" })
      .option("days", { type: "number", describe: "override db.cold_after_days" })
      .option("budget", { type: "number", describe: "wall-clock budget in ms (default db.cycle_budget_ms)" })
      .option("seal", { type: "boolean", default: false, describe: "also seal closed months (VACUUM INTO + zstd-3) after the move" })
      .option("json", { type: "boolean", default: false }),
  handler: Effect.fn("Cli.db.cold")(function* (args: { dry: boolean; days?: number; budget?: number; seal: boolean; json: boolean }) {
    const config = yield* Config.Service
    const db = (yield* config.getGlobal()).db
    const policy = ColdStorage.fromConfig(db)
    const options = {
      ...policy.options,
      ...(args.days === undefined ? {} : { afterDays: Math.max(0, Math.floor(args.days)) }),
      ...(args.budget === undefined ? {} : { budgetMs: Math.max(1, Math.floor(args.budget)) }),
      dryRun: args.dry || policy.options.dryRun,
      integrityEveryMs: 0,
      // An explicit run moves every eligible session; the triggers gate only idle passes.
      force: true,
    }
    const file = Database.path()
    if (!args.dry && options.requireBackup && !ColdStorage.readBackupRecord(file) && !ColdStorage.status(file).sessions.cold) {
      const guard = diskGuardRefusal(DatabaseUpkeep.freeDiskBytes(file), options.minFreeBytes)
      if (guard) return yield* fail(guard)
      console.error("no verified backup yet: writing one first (VACUUM INTO + zstd)...")
      yield* Effect.tryPromise(() => ColdStorage.backupAuto(file, { keep: policy.backupKeep })).pipe(
        Effect.catch((error) => fail(`backup failed: ${String(error)}`)),
      )
    }
    const result = yield* Effect.promise(() => ColdStorage.runCycle({ filename: file, options }))
    const seal =
      args.seal && !args.dry
        ? yield* Effect.promise(() =>
            ColdStorage.sealPass(file, { afterDays: options.afterDays, sealAfterDays: policy.sealAfterDays, minFreeBytes: options.minFreeBytes }),
          )
        : undefined
    if (args.json) {
      console.log(JSON.stringify(seal ? { ...result, seal } : result, null, 2))
      return
    }
    if (result.status === "dry-run")
      console.log(`dry run: ${result.eligibleSessions} sessions, ${result.eligibleRows} part rows, ${(result.eligibleBytes / 1048576).toFixed(1)} MB would move`)
    else
      console.log(
        `cold storage ${result.status}${result.reason ? ` (${result.reason})` : ""}: ${result.sessionsMoved} moved, ${result.sessionsResumed} resumed, ${result.sessionsAborted} aborted, ${result.rowsMoved} rows, ${(result.bytesMoved / 1048576).toFixed(1)} MB, ${result.batches} batches, max batch ${result.maxBatchMs} ms, ${result.durationMs} ms; ${result.eligibleSessions} eligible left`,
      )
    for (const [file, check] of Object.entries(result.integrity)) console.log(`integrity ${check}  ${file}`)
    for (const error of result.errors) console.log(`error ${error}`)
    if (seal)
      console.log(
        `seal ${seal.status}${seal.reason ? ` (${seal.reason})` : ""}: ${seal.sealed.map((item) => `${item.file} ${(item.rawBytes / 1048576).toFixed(1)} -> ${(item.zstBytes / 1048576).toFixed(1)} MB`).join(", ") || "none"}; ${seal.durationMs} ms`,
      )
    for (const error of seal?.errors ?? []) console.log(`error ${error}`)
    if (result.status === "error" || seal?.status === "error") return yield* fail("cold storage failed")
  }),
})

const RestoreCommand = effectCmd({
  command: "restore <session>",
  describe: "copy a cold session's parts back into the live database (opening the session does this too)",
  instance: false,
  builder: (yargs: Argv) => yargs.positional("session", { type: "string", demandOption: true, describe: "session id, or 'all'" }),
  handler: Effect.fn("Cli.db.restore")(function* (args: { session: string }) {
    const { db } = yield* Database.Service
    const ids =
      args.session === "all"
        ? (yield* db
            .all<{ session_id: string }>(sql`SELECT session_id FROM archive_catalog WHERE kind = 'cold-session' AND state IN ('moving', 'cold', 'restoring')`)
            .pipe(Effect.orDie)).map((row) => row.session_id)
        : [args.session]
    let rows = 0
    let failed = 0
    // Paced like the cold move: bounded batches with gaps between them.
    yield* Effect.promise(() =>
      ColdStorage.restoreAll(Database.path(), ids, (id, result) => {
        rows += result.rows
        if (result.error) {
          failed++
          console.log(`error ${id}: ${result.error}`)
        } else if (args.session !== "all") console.log(`${id}: ${result.restored ? `restored ${result.rows} rows in ${result.durationMs} ms` : `not cold (${result.state ?? "hot"})`}`)
      }),
    )
    if (args.session === "all") {
      console.log(`restored ${ids.length - failed} session(s), ${rows} rows`)
      const guard = ColdStorage.guardVersion(Database.path())
      console.log(
        guard !== undefined && guard > ColdStorage.BASE_VERSION
          ? `downgrade guard still on (schema marker ${guard})`
          : "downgrade guard off: older binaries can open this database",
      )
    }
    if (failed) return yield* fail(`${failed} restore(s) failed`)
  }),
})

const BackupCommand = effectCmd({
  command: "backup",
  describe: "write a verified backup now (VACUUM INTO, writers keep going; quick_check, row counts, sha256, zstd-3), kept with the automatic backups",
  instance: false,
  builder: (yargs: Argv) =>
    yargs.option("to", { type: "string", describe: "target file (default: the rotated automatic backups in <database>-backup/)" }),
  handler: Effect.fn("Cli.db.backup")(function* (args: { to?: string }) {
    const file = Database.path()
    const need = DatabaseUpkeep.bytes(file).main * 1.2 + 1024 * 1024 * 1024
    const free = DatabaseUpkeep.freeDiskBytes(args.to ? path.dirname(path.resolve(args.to)) : file)
    if (free > 0 && free < need) return yield* fail(`free disk ${free} bytes below the backup need ${Math.round(need)} (1.2 x database + 1 GB)`)
    const started = Date.now()
    const config = yield* Config.Service
    const policy = ColdStorage.fromConfig((yield* config.getGlobal()).db)
    const guard = diskGuardRefusal(free, policy.options.minFreeBytes)
    if (guard) return yield* fail(guard)
    if (args.to) {
      const record = yield* Effect.tryPromise(() => ColdStorage.backupTo(file, path.resolve(args.to!))).pipe(
        Effect.catch((error) => fail(String(error))),
      )
      console.log(`backup ${record.path} ${record.bytes} bytes zstd, check ${record.check}, ${Date.now() - started} ms`)
      return
    }
    const result = yield* Effect.tryPromise(() => ColdStorage.backupAuto(file, { keep: policy.backupKeep })).pipe(
      Effect.catch((error) => fail(String(error))),
    )
    ColdStorage.logPass(file, { kind: "backup", status: "ok", bytes: result.entry.bytes, durationMs: Date.now() - started, detail: { file: result.entry.file, removed: result.removed } })
    console.log(
      `backup ${result.entry.file} ${result.entry.bytes} bytes zstd (raw ${result.entry.rawBytes}), sha256 ${result.entry.sha256.slice(0, 16)}..., check ${result.entry.check}, ${Date.now() - started} ms${result.removed.length ? `; rotated out ${result.removed.join(", ")}` : ""}`,
    )
  }),
})

export const DbCommand = effectCmd({
  command: "db",
  describe: "database tools",
  instance: false,
  builder: (yargs: Argv) => {
    return yargs.command(QueryCommand).command(PathCommand).command(StatusCommand).command(VacuumCommand).command(ColdCommand).command(RestoreCommand).command(BackupCommand).demandCommand()
  },
  handler: Effect.fn("Cli.db")(function* () {}),
})
