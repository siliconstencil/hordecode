import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261123001808_xh_peer_instance_run_state_owner",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`peer_instance\` (
          \`id\` text PRIMARY KEY,
          \`pid\` integer NOT NULL,
          \`directory\` text NOT NULL,
          \`protocol\` text NOT NULL,
          \`version\` text NOT NULL,
          \`started_at\` integer NOT NULL,
          \`heartbeat_at\` integer NOT NULL,
          \`state\` text NOT NULL
        );
      `)
      yield* tx.run(`ALTER TABLE \`session_run_state\` ADD \`owner\` text DEFAULT '' NOT NULL;`)
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_instance_heartbeat_idx\` ON \`peer_instance\` (\`heartbeat_at\`);`,
      )
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_instance_directory_idx\` ON \`peer_instance\` (\`directory\`,\`state\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
