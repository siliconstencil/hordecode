import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261205233133_memory_fts_body_idx",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`body_idx\` text DEFAULT '' NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
