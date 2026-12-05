import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261205232842_history_fts_body_idx",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`history_index_migration\` (
          \`version\` integer PRIMARY KEY,
          \`phase\` text NOT NULL,
          \`cursor\` integer DEFAULT 0 NOT NULL,
          \`fts_end\` integer DEFAULT 0 NOT NULL,
          \`part_end\` integer DEFAULT 0 NOT NULL
        );
      `)
      yield* tx.run(`ALTER TABLE \`history_fts\` ADD \`body_idx\` text DEFAULT '' NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
