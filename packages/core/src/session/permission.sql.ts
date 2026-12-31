import { sql } from "drizzle-orm"
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core"
import { ProjectTable } from "@opencode-ai/project/project.sql"
import type { Ruleset } from "@opencode-ai/core/permission"
import { Timestamps } from "@opencode-ai/core/storage/schema.sql"

// Moved out of session.sql.ts so that file could become a pure re-export
// shim without drizzle-kit seeing the shared session/message/part/todo tables
// declared twice (once via ./sql directly, once via the shim's re-export).
// This is the "permission" shape (one JSON ruleset row per project) --
// see packages/core/src/permission/index.ts.
// The per-row action/resource ACL table is PermissionSavedTable below, with
// live consumer packages/core/src/permission/saved.ts; do not confuse the two.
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
    // opencode 1.19.6 packages/core/src/permission/saved.ts keeps rows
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

// Hordecode-own (consent ledger): what the user was asked and what was answered. A record only: nothing reads a row
// to allow anything, because a process with a shell could write one. No foreign key: it outlives its session.
export const PermissionLedgerTable = sqliteTable(
  "permission_ledger",
  {
    id: text().primaryKey(),
    time: integer().notNull(),
    asked_at: integer(),
    // answer | withdrawn | mode
    kind: text().notNull(),
    session_id: text(),
    root_id: text(),
    message_id: text(),
    directory: text().notNull(),
    permission: text().notNull(),
    patterns: text({ mode: "json" }).notNull().$type<string[]>(),
    // once | always | reject | withdrawn | on | off
    answer: text().notNull(),
    // Who decided: see opencode/src/permission/ledger.ts By.
    decided_by: text().notNull(),
    note: text(),
  },
  (table) => [
    index("permission_ledger_time_idx").on(table.time),
    index("permission_ledger_root_idx").on(table.root_id, table.time),
  ],
)
