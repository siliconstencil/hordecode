import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261225073321_peer_session",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`peer_session\` (
          \`session_id\` text PRIMARY KEY,
          \`instance_id\` text NOT NULL,
          \`directory\` text NOT NULL,
          \`at\` integer NOT NULL
        );
      `)
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_session_instance_idx\` ON \`peer_session\` (\`instance_id\`,\`at\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
