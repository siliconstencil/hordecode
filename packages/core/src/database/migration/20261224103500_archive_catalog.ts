import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261224103500_archive_catalog",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`archive_catalog\` (
          \`id\` text PRIMARY KEY,
          \`kind\` text DEFAULT 'cold-session' NOT NULL,
          \`session_id\` text UNIQUE,
          \`file\` text NOT NULL,
          \`sealed\` integer DEFAULT 0 NOT NULL,
          \`state\` text NOT NULL,
          \`part_rows\` integer DEFAULT 0 NOT NULL,
          \`part_bytes\` integer DEFAULT 0 NOT NULL,
          \`history_rows\` integer DEFAULT 0 NOT NULL,
          \`hash\` text,
          \`session_time_updated\` integer DEFAULT 0 NOT NULL,
          \`project_id\` text,
          \`directory\` text,
          \`parent_id\` text,
          \`title\` text DEFAULT '' NOT NULL,
          \`topics\` text DEFAULT '' NOT NULL,
          \`time_from\` integer,
          \`time_to\` integer,
          \`moved_at\` integer,
          \`restored_at\` integer
        );
      `)
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`archive_part\` (
          \`part_id\` text PRIMARY KEY,
          \`session_id\` text NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`db_upkeep_log\` (
          \`id\` integer PRIMARY KEY AUTOINCREMENT,
          \`at\` integer NOT NULL,
          \`kind\` text NOT NULL,
          \`status\` text NOT NULL,
          \`rows\` integer DEFAULT 0 NOT NULL,
          \`bytes\` integer DEFAULT 0 NOT NULL,
          \`duration_ms\` integer DEFAULT 0 NOT NULL,
          \`max_batch_ms\` integer DEFAULT 0 NOT NULL,
          \`detail\` text
        );
      `)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`archive_catalog_state_idx\` ON \`archive_catalog\` (\`state\`);`)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`archive_part_session_idx\` ON \`archive_part\` (\`session_id\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
