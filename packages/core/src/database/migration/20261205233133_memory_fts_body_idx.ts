import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

// Fork delta: MiMo v0.1.18 memory/migration.ts adds the Han-isolated body_idx
// search column to memory_fts (v0.1.16 indexes the raw body).
export default {
  id: "20261205233133_memory_fts_body_idx",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`body_idx\` text DEFAULT '' NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
