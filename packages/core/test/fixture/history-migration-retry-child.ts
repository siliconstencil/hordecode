import { sql } from "drizzle-orm"
import { Database } from "../../src/storage"
import { startIndexMigration, stopIndexMigration } from "../../src/history/index-migration"

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(check: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > deadline) return false
    await wait(5)
  }
  return true
}

Database.use((db) => {
  db.run(sql`PRAGMA foreign_keys = OFF`)
  db.run(
    sql`CREATE TABLE IF NOT EXISTS history_index_migration (version integer PRIMARY KEY, phase text NOT NULL, cursor integer NOT NULL DEFAULT 0, fts_end integer NOT NULL DEFAULT 0, part_end integer NOT NULL DEFAULT 0)`,
  )
  db.run(sql`DELETE FROM history_index_migration`)
  db.run(sql`INSERT INTO history_index_migration (version, phase, cursor, fts_end, part_end) VALUES (1, 'clean', 0, 0, 0)`)
})

const db = Database.Client()
// history_fts is intentionally absent so every batch fails until the scheduler gives up.
startIndexMigration(db, { startDelayMs: 1, quickDelayMs: 1, slowDelayMs: 2, maxAttempts: 3 })

const failed = await waitFor(
  () =>
    Database.use((client) =>
      client.get<{ phase: string }>(sql`SELECT phase FROM history_index_migration WHERE version = 1`)?.phase === "failed",
    ),
)
const afterWait = Database.use((client) =>
  client.get<{ phase: string }>(sql`SELECT phase FROM history_index_migration WHERE version = 1`)?.phase,
)
startIndexMigration(db, { startDelayMs: 1, quickDelayMs: 1, slowDelayMs: 2, maxAttempts: 3 })
await wait(20)
const afterRestart = Database.use((client) =>
  client.get<{ phase: string }>(sql`SELECT phase FROM history_index_migration WHERE version = 1`)?.phase,
)
stopIndexMigration(db)
console.log(JSON.stringify({ failed, afterWait, afterRestart }))
Database.close()
process.exit(0)
