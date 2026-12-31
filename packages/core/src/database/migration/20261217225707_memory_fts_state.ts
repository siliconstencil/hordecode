import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261217225707_memory_fts_state",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`memory_fts_state\` (
          \`id\` integer PRIMARY KEY,
          \`version\` integer NOT NULL,
          \`backfill_done\` integer DEFAULT 0 NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
