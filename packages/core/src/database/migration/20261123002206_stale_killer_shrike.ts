import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261123002206_stale_killer_shrike",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`db_upkeep\` (
          \`id\` integer PRIMARY KEY,
          \`owner\` text NOT NULL,
          \`expires_at\` integer NOT NULL,
          \`heartbeat_at\` integer,
          \`last_run_at\` integer,
          \`last_status\` text,
          \`last_duration_ms\` integer,
          \`last_rows_removed\` integer,
          \`last_error\` text,
          \`vacuum_at\` integer,
          \`vacuum_duration_ms\` integer,
          \`busy_count\` integer DEFAULT 0 NOT NULL
        );
      `)
    })
  },
} satisfies DatabaseMigration.Migration
