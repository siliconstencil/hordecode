import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { Database } from "../../src/storage"
import { backfillAll } from "../../src/history/backfill"

Database.use((db) => {
  db.run(sql`PRAGMA foreign_keys = OFF`)
  db.run(
    sql`CREATE TABLE IF NOT EXISTS session (id text PRIMARY KEY, project_id text NOT NULL, time_updated integer NOT NULL, time_created integer NOT NULL DEFAULT 0, slug text, directory text, title text, version text, share_url text, summary_additions integer DEFAULT 0, summary_deletions integer DEFAULT 0, summary_files integer DEFAULT 0, summary_diffs text, revert text, permission text, time_compacting integer, time_archived integer, workspace_id text, parent_id text)`,
  )
  db.run(
    sql`CREATE TABLE IF NOT EXISTS message (id text PRIMARY KEY, session_id text NOT NULL, agent_id text NOT NULL DEFAULT 'main', time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)`,
  )
  db.run(
    sql`CREATE TABLE IF NOT EXISTS part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)`,
  )
  db.run(
    sql`CREATE TABLE IF NOT EXISTS history_fts (part_id text PRIMARY KEY, session_id text NOT NULL, message_id text NOT NULL, project_id text NOT NULL, kind text NOT NULL, tool_name text, body text NOT NULL, body_idx text NOT NULL DEFAULT '', time_created integer NOT NULL)`,
  )
  db.run(
    sql`CREATE VIRTUAL TABLE IF NOT EXISTS history_fts_idx USING fts5(body_idx, content='history_fts', content_rowid='rowid', tokenize='unicode61 remove_diacritics 1')`,
  )
  db.run(sql`INSERT INTO session (id, project_id, time_updated) VALUES ('ses_map', 'prj_map', 1)`)
  db.run(sql`INSERT INTO message (id, session_id, agent_id, time_created, time_updated, data) VALUES ('msg_map', 'ses_map', 'main', 1, 1, '{"role":"user"}')`)
  db.run(
    sql`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_map', 'msg_map', 'ses_map', 123, 123, '{"type":"text","text":"mapped backfill body"}')`,
  )
  // A type that never gets a row.
  db.run(
    sql`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_a', 'msg_map', 'ses_map', 122, 122, '{"type":"step-start"}')`,
  )
})

const parse = JSON.parse
let parsed = 0
JSON.parse = ((text: string, reviver?: never) => {
  if (text.includes("step-start")) parsed++
  return parse(text, reviver)
}) as typeof JSON.parse

await Effect.runPromise(
  backfillAll(new Set(["user_text"] as const) as never, { budgetMs: 5000, batchPauseMs: 0, sessionPauseMs: 0 }),
)
const indexed = Database.use((db) => db.get<{ n: number }>(sql`SELECT count(*) AS n FROM history_fts`)!.n)
console.log(JSON.stringify({ indexed, parsed }))
Database.close()
process.exit(0)
