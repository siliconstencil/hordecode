import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261121212436_permission_saved_directory",
  up(tx) {
    return Effect.gen(function* () {
      // SX2: additive + nullable only; existing rows keep their values and
      // gain a NULL directory (legacy project-wide grant).
      yield* tx.run(`ALTER TABLE \`permission_saved\` ADD \`directory\` text;`)
      // Drizzle-kit does not emit a drop/recreate when only an index WHERE
      // predicate changes, so the legacy project-wide index is replaced here.
      // Without this, two non-git directories could not save the same resource.
      yield* tx.run(`DROP INDEX IF EXISTS \`permission_saved_project_action_resource_idx\`;`)
      yield* tx.run(
        `CREATE UNIQUE INDEX IF NOT EXISTS \`permission_saved_project_action_resource_idx\` ON \`permission_saved\` (\`project_id\`,\`action\`,\`resource\`) WHERE "permission_saved"."directory" IS NULL;`,
      )
      yield* tx.run(
        `CREATE UNIQUE INDEX IF NOT EXISTS \`permission_saved_project_action_resource_directory_idx\` ON \`permission_saved\` (\`project_id\`,\`action\`,\`resource\`,\`directory\`) WHERE "permission_saved"."directory" IS NOT NULL;`,
      )
    })
  },
} satisfies DatabaseMigration.Migration
