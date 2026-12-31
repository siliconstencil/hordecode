import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261223070217_peer_exchange",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`peer_exchange\` (
          \`id\` text PRIMARY KEY,
          \`rev\` integer DEFAULT 0 NOT NULL,
          \`lane\` text NOT NULL,
          \`state\` text NOT NULL,
          \`from_session_id\` text,
          \`from_name\` text,
          \`from_instance_id\` text NOT NULL,
          \`from_directory\` text NOT NULL,
          \`to_session_id\` text NOT NULL,
          \`to_name\` text,
          \`to_directory\` text NOT NULL,
          \`child_session_id\` text,
          \`ref_id\` text,
          \`part_id\` text,
          \`preview\` text,
          \`text_hash\` text NOT NULL,
          \`text_length\` integer NOT NULL,
          \`reply_length\` integer,
          \`tools\` text,
          \`result\` text,
          \`cost\` real,
          \`cancel_requested\` integer DEFAULT 0 NOT NULL,
          \`created_at\` integer NOT NULL,
          \`finished_at\` integer
        );
      `)
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_exchange_directory_idx\` ON \`peer_exchange\` (\`to_directory\`,\`created_at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_exchange_to_idx\` ON \`peer_exchange\` (\`to_session_id\`,\`state\`);`,
      )
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_exchange_child_idx\` ON \`peer_exchange\` (\`child_session_id\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
