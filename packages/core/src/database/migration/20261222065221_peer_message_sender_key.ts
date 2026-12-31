import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261222065221_peer_message_sender_key",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`ALTER TABLE \`peer_message\` ADD \`sender_key\` text;`)
      // Existing rows keep their old identity (the instance id) so the swap
      // below cannot create a duplicate under the new unique index.
      yield* tx.run(`UPDATE \`peer_message\` SET \`sender_key\` = 'inst:' || \`sender_instance_id\` WHERE \`sender_key\` IS NULL;`)
      yield* tx.run(`DROP INDEX IF EXISTS \`peer_message_dedup_idx\`;`)
      yield* tx.run(
        `CREATE UNIQUE INDEX IF NOT EXISTS \`peer_message_dedup_idx\` ON \`peer_message\` (\`receiver_session_id\`,\`sender_key\`,\`message_id\`) WHERE state <> 'failed';`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
