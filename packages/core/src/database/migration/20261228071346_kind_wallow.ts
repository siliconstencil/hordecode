import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261228071346_kind_wallow",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`hit_count\` integer DEFAULT 0 NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`last_hit_at\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
