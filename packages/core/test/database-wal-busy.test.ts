import { describe, expect, test } from "bun:test"
import { Database as Sqlite } from "bun:sqlite"
import path from "path"
import { Effect, Exit } from "effect"
import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { layer as sqliteLayer } from "#sqlite"
import { Database } from "@opencode-ai/core/database/database"
import { tmpdir } from "./fixture/tmpdir"

// MRACE: a concurrent first start holds the write lock while the file is still
// in DELETE journal mode. The journal mode switch then blocks for seconds and
// fails, so the effect path must not repeat it: the native connection layer
// already switches the file with fail-fast semantics.
describe("connection configuration under a concurrent lock", () => {
  test(
    "does not fail or block on the journal mode switch",
    async () => {
      await using tmp = await tmpdir()
      const file = path.join(tmp.path, "wal-busy.sqlite")
      const holder = new Sqlite(file, { create: true })
      holder.run("PRAGMA journal_mode = DELETE")
      holder.run("CREATE TABLE IF NOT EXISTS t(x)")
      holder.run("BEGIN IMMEDIATE")
      holder.run("INSERT INTO t VALUES (1)")

      const makeDatabase = EffectDrizzleSqlite.makeWithDefaults()
      let elapsed = Number.POSITIVE_INFINITY
      const program = Effect.gen(function* () {
        const db = yield* makeDatabase
        const start = performance.now()
        yield* Database.configureConnection(db)
        elapsed = performance.now() - start
      })

      try {
        const exit = await Effect.runPromiseExit(
          program.pipe(Effect.provide(sqliteLayer({ filename: file })), Effect.scoped),
        )
        expect(Exit.isSuccess(exit)).toBe(true)
        expect(elapsed).toBeLessThan(1_000)
      } finally {
        try {
          holder.run("ROLLBACK")
        } catch {}
        holder.close()
      }
    },
    30_000,
  )
})
