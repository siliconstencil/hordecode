import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261123042705_wild_expediter",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`db_upkeep\` ADD \`cursor_time\` integer;`)
      yield* tx.run(`ALTER TABLE \`db_upkeep\` ADD \`cursor_id\` text;`)
      yield* tx.run(`ALTER TABLE \`db_upkeep\` ADD \`last_estimated_rows\` integer;`)
      yield* tx.run(`ALTER TABLE \`db_upkeep\` ADD \`last_rows_remaining\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
