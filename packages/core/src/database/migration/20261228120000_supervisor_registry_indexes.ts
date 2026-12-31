import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

// Hordecode-own: 20261228080000_supervisor_registry_fk rebuilt the table and restored one of the
// four indexes declared in packages/supervisor/src/supervisor.sql.ts; restore the other three.
export const statements = [
  `CREATE INDEX IF NOT EXISTS \`supervisor_registry_session_agent_idx\` ON \`supervisor_registry\` (\`session_id\`,\`agent\`)`,
  `CREATE INDEX IF NOT EXISTS \`supervisor_registry_session_parent_idx\` ON \`supervisor_registry\` (\`session_id\`,\`parent_supervisor_id\`)`,
  `CREATE INDEX IF NOT EXISTS \`supervisor_registry_status_idx\` ON \`supervisor_registry\` (\`status\`)`,
  `CREATE INDEX IF NOT EXISTS \`supervisor_registry_status_last_turn_idx\` ON \`supervisor_registry\` (\`status\`,\`last_turn_time\`)`,
]

export default {
  id: "20261228120000_supervisor_registry_indexes",
  up(tx) {
    return Effect.forEach(statements, (statement) => tx.run(statement), { discard: true })
  },
} satisfies DatabaseMigration.Migration
