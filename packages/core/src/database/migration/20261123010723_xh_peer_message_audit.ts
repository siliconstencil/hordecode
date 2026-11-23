import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261123010723_xh_peer_message_audit",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`peer_audit\` (
          \`id\` text PRIMARY KEY,
          \`at\` integer NOT NULL,
          \`instance_id\` text NOT NULL,
          \`peer_id\` text,
          \`action\` text NOT NULL,
          \`directory\` text,
          \`reason\` text
        );
      `)
      yield* tx.run(`
        CREATE TABLE IF NOT EXISTS \`peer_message\` (
          \`id\` text PRIMARY KEY,
          \`message_id\` text NOT NULL,
          \`conversation_id\` text,
          \`reply_to\` text,
          \`receiver_session_id\` text NOT NULL,
          \`receiver_instance_id\` text NOT NULL,
          \`receiver_directory\` text NOT NULL,
          \`sender_instance_id\` text NOT NULL,
          \`sender_directory\` text NOT NULL,
          \`sender_session_id\` text,
          \`sender_name\` text,
          \`body\` text NOT NULL,
          \`state\` text NOT NULL,
          \`claim_id\` text,
          \`claimed_at\` integer,
          \`delivered_at\` integer,
          \`expires_at\` integer NOT NULL,
          \`hop\` integer DEFAULT 0 NOT NULL,
          \`created_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`peer_audit_at_idx\` ON \`peer_audit\` (\`at\`);`)
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_audit_instance_idx\` ON \`peer_audit\` (\`instance_id\`,\`at\`);`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX IF NOT EXISTS \`peer_message_dedup_idx\` ON \`peer_message\` (\`receiver_session_id\`,\`sender_instance_id\`,\`message_id\`) WHERE state <> 'failed';`,
      )
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_message_receiver_state_idx\` ON \`peer_message\` (\`receiver_session_id\`,\`state\`,\`id\`);`,
      )
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`peer_message_directory_state_idx\` ON \`peer_message\` (\`receiver_directory\`,\`state\`);`,
      )
      yield* tx.run(`CREATE INDEX IF NOT EXISTS \`peer_message_created_idx\` ON \`peer_message\` (\`created_at\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
