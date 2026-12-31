import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

// Hordecode-own: storage/db.ts bootstrap created supervisor_registry without the session
// foreign key before 20260811_supervisor_registry_rename ran, and that migration's CREATE TABLE IF NOT EXISTS then did
// nothing, so registry rows outlived their sessions (192 orphans in a real database). Rebuild the table with the
// cascade once, dropping rows whose session is gone.
export default {
  id: "20261228080000_supervisor_registry_fk",
  up(tx) {
    return Effect.gen(function* () {
      const fks = yield* tx.all<{ table: string }>(`SELECT "table" FROM pragma_foreign_key_list('supervisor_registry')`)
      if (fks.some((fk) => fk.table === "session")) return
      const cols = `session_id, supervisor_id, mode, parent_supervisor_id, status, last_outcome, lifecycle, agent, description,
        context_mode, context_watermark, background, tools, last_turn_time, turn_count, last_activity_time, last_error,
        instance_id, time_completed, time_created, time_updated`
      yield* tx.run(`CREATE TABLE \`supervisor_registry_fk\` (
        \`session_id\` text NOT NULL,
        \`supervisor_id\` text NOT NULL,
        \`mode\` text NOT NULL,
        \`parent_supervisor_id\` text,
        \`status\` text NOT NULL,
        \`last_outcome\` text,
        \`lifecycle\` text NOT NULL,
        \`agent\` text NOT NULL,
        \`description\` text NOT NULL,
        \`context_mode\` text NOT NULL,
        \`context_watermark\` text,
        \`background\` integer NOT NULL,
        \`tools\` text,
        \`last_turn_time\` integer NOT NULL,
        \`turn_count\` integer DEFAULT 0 NOT NULL,
        \`last_activity_time\` integer,
        \`last_error\` text,
        \`instance_id\` text NOT NULL DEFAULT '',
        \`time_completed\` integer,
        \`time_created\` integer NOT NULL,
        \`time_updated\` integer NOT NULL,
        CONSTRAINT \`supervisor_registry_pk\` PRIMARY KEY(\`session_id\`, \`supervisor_id\`),
        CONSTRAINT \`fk_supervisor_registry_session_id_session_id_fk\` FOREIGN KEY (\`session_id\`) REFERENCES \`session\`(\`id\`) ON DELETE CASCADE
      )`)
      yield* tx.run(
        `INSERT INTO \`supervisor_registry_fk\` (${cols}) SELECT ${cols} FROM \`supervisor_registry\` r WHERE EXISTS (SELECT 1 FROM \`session\` s WHERE s.id = r.session_id)`,
      )
      yield* tx.run(`DROP TABLE \`supervisor_registry\``)
      yield* tx.run(`ALTER TABLE \`supervisor_registry_fk\` RENAME TO \`supervisor_registry\``)
      yield* tx.run(
        `CREATE INDEX IF NOT EXISTS \`supervisor_registry_session_agent_idx\` ON \`supervisor_registry\` (\`session_id\`,\`agent\`)`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
