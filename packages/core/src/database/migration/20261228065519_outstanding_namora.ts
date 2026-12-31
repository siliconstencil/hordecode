import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261228065519_outstanding_namora",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`memory_fts\` ADD \`embedding_model\` text;`)
    })
  },
} satisfies DatabaseMigration.Migration
