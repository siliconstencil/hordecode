import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261123043406_lush_texas_twister",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`session_time_updated_id_idx\` ON \`session\` (\`time_updated\`,\`id\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
