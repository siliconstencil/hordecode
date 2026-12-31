import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261214224746_upkeep_full_pass",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`db_upkeep\` ADD \`last_full_pass_at\` integer;`)
    })
  },
} satisfies DatabaseMigration.Migration
