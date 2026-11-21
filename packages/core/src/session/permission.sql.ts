import { sql } from "drizzle-orm"
import { sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { ProjectTable } from "@opencode-ai/project/project.sql"
import type { Ruleset } from "@opencode-ai/core/permission"
import { Timestamps } from "@opencode-ai/core/storage/schema.sql"

// Moved out of session.sql.ts so that file could become a pure re-export
// shim without drizzle-kit seeing the shared session/message/part/todo tables
// declared twice (once via ./sql directly, once via the shim's re-export).
// This is the "permission" shape (one JSON ruleset row per project) --
// see packages/core/src/permission/index.ts.
// packages/core/src/permission/sql.ts's per-row action/resource ACL table
// has no live (non-test) consumer; do not confuse the two.
export const PermissionTable = sqliteTable("permission", {
  project_id: text()
    .primaryKey()
    .references(() => ProjectTable.id, { onDelete: "cascade" }),
  ...Timestamps,
  data: text({ mode: "json" }).notNull().$type<Ruleset>(),
})

export const PermissionSavedTable = sqliteTable(
  "permission_saved",
  {
    id: text().primaryKey(),
    project_id: text()
      .notNull()
      .references(() => ProjectTable.id, { onDelete: "cascade" }),
    action: text().notNull(),
    resource: text().notNull(),
    // SX2: opencode 1.19.6 packages/core/src/permission/saved.ts keeps rows
    // project-wide; the nullable directory (NULL for git/legacy) is the
    // departure. No row rewrite.
    directory: text(),
    ...Timestamps,
  },
  (table) => [
    // Legacy/git rows (directory NULL) keep the original project-wide dedupe.
    uniqueIndex("permission_saved_project_action_resource_idx")
      .on(table.project_id, table.action, table.resource)
      .where(sql`${table.directory} IS NULL`),
    // Non-git rows dedupe within their exact directory. SQLite treats NULLs as
    // distinct, so a single index on the four columns would lose git dedupe.
    uniqueIndex("permission_saved_project_action_resource_directory_idx")
      .on(table.project_id, table.action, table.resource, table.directory)
      .where(sql`${table.directory} IS NOT NULL`),
  ],
)
