import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no archive tiers.
// Full-text index of archive_catalog (title, topics, directory) and its sync
// triggers. drizzle cannot declare FTS5, so the tables come from the generated
// archive_catalog migration and this one adds the index; the fresh-database path
// in migration.ts runs the same statements after schema.up().
export const STATEMENTS = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS \`archive_catalog_fts\` USING fts5(title, topics, directory, content='archive_catalog', content_rowid='rowid')`,
  `CREATE TRIGGER IF NOT EXISTS \`archive_catalog_ai\` AFTER INSERT ON \`archive_catalog\` BEGIN
    INSERT INTO archive_catalog_fts(rowid, title, topics, directory) VALUES (NEW.rowid, NEW.title, NEW.topics, COALESCE(NEW.directory, ''));
  END`,
  `CREATE TRIGGER IF NOT EXISTS \`archive_catalog_ad\` AFTER DELETE ON \`archive_catalog\` BEGIN
    INSERT INTO archive_catalog_fts(archive_catalog_fts, rowid, title, topics, directory) VALUES ('delete', OLD.rowid, OLD.title, OLD.topics, COALESCE(OLD.directory, ''));
  END`,
  `CREATE TRIGGER IF NOT EXISTS \`archive_catalog_au\` AFTER UPDATE OF title, topics, directory ON \`archive_catalog\` BEGIN
    INSERT INTO archive_catalog_fts(archive_catalog_fts, rowid, title, topics, directory) VALUES ('delete', OLD.rowid, OLD.title, OLD.topics, COALESCE(OLD.directory, ''));
    INSERT INTO archive_catalog_fts(rowid, title, topics, directory) VALUES (NEW.rowid, NEW.title, NEW.topics, COALESCE(NEW.directory, ''));
  END`,
]

export default {
  id: "20261224235900_archive_catalog_fts",
  up(tx) {
    return Effect.gen(function* () {
      for (const statement of STATEMENTS) yield* tx.run(statement)
    })
  },
} satisfies DatabaseMigration.Migration
