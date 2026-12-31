import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261223101837_peer_ask",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`peer_ask\` (
          \`id\` text PRIMARY KEY,
          \`exchange_id\` text NOT NULL,
          \`from_instance_id\` text NOT NULL,
          \`permission\` text NOT NULL,
          \`patterns\` text NOT NULL,
          \`metadata\` text NOT NULL,
          \`state\` text NOT NULL,
          \`claimed_by\` text,
          \`created_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`peer_ask_exchange_idx\` ON \`peer_ask\` (\`exchange_id\`,\`state\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
