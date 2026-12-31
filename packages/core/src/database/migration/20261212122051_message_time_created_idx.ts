import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261212122051_message_time_created_idx",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`message_time_created_idx\` ON \`message\` (\`time_created\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
