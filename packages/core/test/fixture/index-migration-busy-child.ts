import { sql } from "drizzle-orm"
import { Database } from "../../src/storage"
import { migrateIndexBatch } from "../../src/history/index-migration"

Database.use((db) => {
  db.run(sql`CREATE TABLE IF NOT EXISTS history_fts (part_id text PRIMARY KEY, session_id text NOT NULL, message_id text NOT NULL, project_id text NOT NULL, kind text NOT NULL, tool_name text, body text NOT NULL, body_idx text NOT NULL DEFAULT '', time_created integer NOT NULL)`)
  db.run(sql`CREATE TABLE IF NOT EXISTS history_index_migration (version integer PRIMARY KEY, phase text NOT NULL, cursor integer NOT NULL DEFAULT 0, fts_end integer NOT NULL DEFAULT 0, part_end integer NOT NULL DEFAULT 0)`)
  db.run(sql`CREATE TABLE IF NOT EXISTS message (id text PRIMARY KEY, session_id text NOT NULL, agent_id text NOT NULL DEFAULT 'main', time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)`)
  db.run(sql`CREATE TABLE IF NOT EXISTS part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)`)
  db.run(sql`CREATE VIRTUAL TABLE IF NOT EXISTS history_fts_idx USING fts5(body_idx, content='history_fts', content_rowid='rowid', tokenize='unicode61 remove_diacritics 1')`)
})

console.log("ready")
await new Promise<void>((resolve) => process.stdin.once("data", () => resolve()))
const start = Date.now()
try {
  migrateIndexBatch(Database.Client())
  console.log(JSON.stringify({ ok: true, ms: Date.now() - start }))
} finally {
  Database.close()
}
process.exit(0)
