import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261205000001_session_title_revision",
  up(tx) {
    return Effect.gen(function* () {
      const columns = (yield* tx.all<{ name: string }>(`PRAGMA table_info(\`session\`)`)).map((column) => column.name)
      if (!columns.includes("title_source"))
        yield* tx.run(`ALTER TABLE \`session\` ADD \`title_source\` text NOT NULL DEFAULT 'user';`)
      if (!columns.includes("title_revision"))
        yield* tx.run(`ALTER TABLE \`session\` ADD \`title_revision\` integer NOT NULL DEFAULT 0;`)
    })
  },
} satisfies DatabaseMigration.Migration
