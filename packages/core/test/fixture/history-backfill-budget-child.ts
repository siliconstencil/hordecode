import { Effect } from "effect"
import { sql } from "drizzle-orm"
import { Database } from "../../src/storage"
import { backfillAll } from "../../src/history/backfill"

const kinds = new Set(["user_text", "assistant_text", "tool_error", "tool_output", "reasoning"] as const)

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
  db.run(sql`INSERT INTO session (id, project_id, time_updated) VALUES ('ses_budget', 'prj_budget', 1)`)
  db.run(sql`INSERT INTO message (id, session_id, agent_id, time_created, time_updated, data) VALUES ('msg_budget', 'ses_budget', 'main', 1, 1, '{"role":"user"}')`)
  const values = Array.from(
    { length: 5000 },
    (_, i) => `('prt_budget_${String(i).padStart(5, "0")}', 'msg_budget', 'ses_budget', 1, 1, '{"type":"text","text":"budget text ${i}"}')`,
  )
  db.run(sql.raw(`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ${values.join(",")}`))
})

await Effect.runPromise(backfillAll(kinds as never, { budgetMs: 10, batchPauseMs: 20, sessionPauseMs: 0 }))
const indexed = Database.use((db) => db.get<{ n: number }>(sql`SELECT count(*) AS n FROM history_fts`)!.n)
console.log(JSON.stringify({ indexed }))
Database.close()
process.exit(0)
