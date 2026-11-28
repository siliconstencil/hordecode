import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261128224230_memory_embedding_stale",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`embedding_stale\` integer DEFAULT 0 NOT NULL;`)
    })
  },
} satisfies DatabaseMigration.Migration
