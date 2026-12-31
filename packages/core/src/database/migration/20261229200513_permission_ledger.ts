import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261229200513_permission_ledger",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`permission_ledger\` (
          \`id\` text PRIMARY KEY,
          \`time\` integer NOT NULL,
          \`asked_at\` integer,
          \`kind\` text NOT NULL,
          \`session_id\` text,
          \`root_id\` text,
          \`message_id\` text,
          \`directory\` text NOT NULL,
          \`permission\` text NOT NULL,
          \`patterns\` text NOT NULL,
          \`answer\` text NOT NULL,
          \`decided_by\` text NOT NULL,
          \`note\` text
        );
      `)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`permission_ledger_time_idx\` ON \`permission_ledger\` (\`time\`);`)
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`permission_ledger_root_idx\` ON \`permission_ledger\` (\`root_id\`,\`time\`);`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
