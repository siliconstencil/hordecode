import type { Argv } from "yargs"
import { spawn } from "child_process"
import { Database } from "@opencode-ai/core/database/database"
import { DatabaseUpkeep } from "@opencode-ai/core/database/upkeep"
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
      .option("estimate", {
        type: "boolean",
        default: false,
        describe: "count superseded rows with a fresh full scan (may take a minute)",
      }),
  handler: Effect.fn("Cli.db.status")(function* (args: { json: boolean; dbstat: boolean; estimate: boolean }) {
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
    if (args.json) {
      console.log(JSON.stringify({ ...status, dbstat }, null, 2))
      return
    }
    const mb = (value: number) => `${(value / (1024 * 1024)).toFixed(1)} MB`
    console.log(`main ${mb(status.mainBytes)}  wal ${mb(status.walBytes)}  shm ${mb(status.shmBytes)}`)
    console.log(
      `pages ${status.pageCount} x ${status.pageSize}  free ${status.freelistPages} (${mb(status.freeBytes)})  auto_vacuum ${status.autoVacuum}  journal ${status.journalMode}`,
    )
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
    if (dbstat?.length) for (const row of dbstat) console.log(`  ${row.name}\t${row.bytes}`)
  }),
})

// Fork addition: upstream v1.19.6 cli/cmd/db.ts has no vacuum command.
const VacuumCommand = effectCmd({
  command: "vacuum",
  describe: "rewrite the database to reclaim free pages (blocks writers; needs 2x file size in free disk)",
  instance: false,
  builder: (yargs: Argv) =>
    yargs.option("force", { type: "boolean", default: false, describe: "run even while a turn is running" }),
  handler: Effect.fn("Cli.db.vacuum")(function* (args: { force: boolean }) {
    const { db } = yield* Database.Service
    const result = yield* DatabaseUpkeep.vacuum(db, { filename: Database.path(), force: args.force })
    if (!result.ran) return yield* fail(result.reason ?? "vacuum skipped")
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

export const DbCommand = effectCmd({
  command: "db",
  describe: "database tools",
  instance: false,
  builder: (yargs: Argv) => {
    return yargs.command(QueryCommand).command(PathCommand).command(StatusCommand).command(VacuumCommand).demandCommand()
  },
  handler: Effect.fn("Cli.db")(function* () {}),
})
