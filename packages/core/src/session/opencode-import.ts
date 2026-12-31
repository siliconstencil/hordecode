import { existsSync } from "fs"
import { idle as waitWriterIdle } from "../database/writer-gate"
import { Log, Filesystem } from "@opencode-ai/core/util"
import { Database, eq, and, inArray } from "@opencode-ai/core/storage"
import { openReadonly, type ReadonlyDb } from "@opencode-ai/core/storage/read-sqlite"
import { ProjectTable } from "@opencode-ai/project/project.sql"
import { ProjectID } from "@opencode-ai/project/schema"
import { resolveMainGitDir, resolveProjectId } from "@opencode-ai/project/project-id"
import { SessionTable, MessageTable, PartTable } from "./sql"
import { importDirectoryConflict } from "./import-scope"
import { ExternalImportTable } from "./external-import.sql"
import type { SessionID, MessageID, PartID } from "./schema"

const log = Log.create({ service: "opencode-import" })

export const DEFAULT_DB_PATH = (() => {
  const xdg = process.env.XDG_DATA_HOME
  const base = xdg || `${process.env.HOME || process.env.USERPROFILE}/.local/share`
  return `${base}/opencode/opencode.db`
})()

function resolveProject(cwd: string): { id: ProjectID; worktree: string; vcs: string | null } {
  if (!cwd || !existsSync(cwd)) return { id: ProjectID.global, worktree: cwd || "/", vcs: null }
  if (!resolveMainGitDir(cwd)) return { id: ProjectID.global, worktree: cwd, vcs: null }
  return { id: resolveProjectId(cwd), worktree: cwd, vcs: "git" }
}

type OcSession = {
  id: string
  project_id: string
  parent_id: string | null
  slug: string
  directory: string
  title: string
  version: string
  share_url: string | null
  summary_additions: number | null
  summary_deletions: number | null
  summary_files: number | null
  summary_diffs: string | null
  revert: string | null
  permission: string | null
  time_created: number
  time_updated: number
  time_compacting: number | null
  time_archived: number | null
  workspace_id: string | null
}

type OcMessage = {
  id: string
  session_id: string
  time_created: number
  time_updated: number
  data: string
}

type OcPart = {
  id: string
  message_id: string
  session_id: string
  time_created: number
  time_updated: number
  data: string
}

export type ImportStats = {
  scanned: number
  imported: number
  resynced: number
  skipped: number
  errors: string[]
}

const BATCH = 200

export async function run(opts?: { force?: boolean; dbPath?: string }): Promise<ImportStats> {
  const dbPath = opts?.dbPath ?? DEFAULT_DB_PATH
  const stats: ImportStats = { scanned: 0, imported: 0, resynced: 0, skipped: 0, errors: [] }
  if (!existsSync(dbPath)) return stats

  let srcDb: ReadonlyDb
  try {
    srcDb = openReadonly(dbPath)
  } catch (e) {
    stats.errors.push(`failed to open ${dbPath}: ${e}`)
    return stats
  }

  try {
    const hasSessionTable = srcDb.get("SELECT name FROM sqlite_master WHERE type='table' AND name='session'")
    if (!hasSessionTable) {
      stats.errors.push(`${dbPath}: missing 'session' table`)
      return stats
    }

    const sessions = srcDb.all("SELECT * FROM session ORDER BY time_created DESC") as OcSession[]

    for (const sess of sessions) {
      stats.scanned++
      try {
        const sourceKey = sess.id
        let existing = Database.use((db) =>
          db
            .select()
            .from(ExternalImportTable)
            .where(and(eq(ExternalImportTable.source, "opencode"), eq(ExternalImportTable.source_key, sourceKey)))
            .get(),
        )
        if (existing && existing.source_mtime === sess.time_updated && !opts?.force) {
          stats.skipped++
          continue
        }

        let existingUpdated: number | undefined
        if (existing) {
          const localSess = Database.use((db) =>
            db
              .select({ updated: SessionTable.time_updated, directory: SessionTable.directory })
              .from(SessionTable)
              .where(eq(SessionTable.id, existing!.session_id))
              .get(),
          )
          if (!localSess) {
            Database.use((db) =>
              db.delete(ExternalImportTable).where(and(eq(ExternalImportTable.source, "opencode"), eq(ExternalImportTable.source_key, sourceKey))).run(),
            )
            existing = undefined
          } else {
            existingUpdated = localSess.updated
          }
        }

        // The SessionTable id is authoritative, not the external link.
        // JSON import preserves the source id and writes no link row, so a
        // later import-opencode must still see that session as foreign.
        const stored = Database.use((db) =>
          db.select({ directory: SessionTable.directory }).from(SessionTable).where(eq(SessionTable.id, sess.id as SessionID)).get(),
        )
        if (importDirectoryConflict(stored?.directory, sess.directory)) {
          stats.skipped++
          stats.errors.push(`Session ${sess.id} already exists in another directory; refusing to import`)
          continue
        }
        // DBX: import writes are legacy; yield while an Effect transaction is open.
        await waitWriterIdle("import.opencode")
        const project = resolveProject(sess.directory)
        const now = Date.now()

        const messages = srcDb.all("SELECT * FROM message WHERE session_id = ? ORDER BY id", sess.id) as OcMessage[]
        if (messages.length === 0) {
          stats.skipped++
          continue
        }

        const messageIds = messages.map((m) => m.id as MessageID)

        const parts: OcPart[] = []
        for (let i = 0; i < messageIds.length; i += BATCH) {
          const batch = messageIds.slice(i, i + BATCH)
          const placeholders = batch.map(() => "?").join(",")
          const batchParts = srcDb.all(
            `SELECT * FROM part WHERE session_id = ? AND message_id IN (${placeholders}) ORDER BY id`,
            sess.id,
            ...batch,
          ) as OcPart[]
          parts.push(...batchParts)
        }

        await Database.transactionAsync((tx) => {
          tx.insert(ProjectTable)
            .values({
              id: project.id,
              worktree: project.worktree as any,
              vcs: project.vcs,
              sandboxes: [],
              time_created: sess.time_created,
              time_updated: sess.time_updated,
            })
            .onConflictDoNothing()
            .run()

          if (existing) {
            if (existing.message_ids?.length) {
              for (let i = 0; i < existing.message_ids.length; i += 500)
                tx.delete(MessageTable)
                  .where(inArray(MessageTable.id, existing.message_ids.slice(i, i + 500)))
                  .run()
            } else {
              tx.delete(MessageTable).where(eq(MessageTable.session_id, sess.id as SessionID)).run()
            }
            tx.update(SessionTable)
              .set({
                project_id: project.id,
                directory: sess.directory,
                version: sess.version,
                time_updated: Math.max(existingUpdated ?? 0, sess.time_updated),
              })
              .where(eq(SessionTable.id, sess.id as SessionID))
              .run()
          } else {
            tx.insert(SessionTable)
              .values({
                id: sess.id as SessionID,
                project_id: project.id,
                parent_id: sess.parent_id as SessionID | null,
                slug: sess.slug,
                directory: sess.directory,
                title: sess.title,
                version: sess.version,
                time_created: sess.time_created,
                time_updated: sess.time_updated,
              })
              .onConflictDoUpdate({
                target: SessionTable.id,
                set: {
                  version: sess.version,
                  time_updated: sess.time_updated,
                },
              })
              .run()
          }

          for (const m of messages) {
            const data = typeof m.data === "string" ? JSON.parse(m.data) : m.data
            tx.insert(MessageTable)
              .values({
                id: m.id as MessageID,
                session_id: sess.id as SessionID,
                agent_id: "main",
                time_created: m.time_created,
                data,
              })
              .onConflictDoUpdate({
                target: MessageTable.id,
                set: { data, time_created: m.time_created },
              })
              .run()
          }

          for (const p of parts) {
            const data = typeof p.data === "string" ? JSON.parse(p.data) : p.data
            tx.insert(PartTable)
              .values({
                id: p.id as PartID,
                message_id: p.message_id as MessageID,
                session_id: sess.id as SessionID,
                time_created: p.time_created,
                data,
              })
              .onConflictDoUpdate({
                target: PartTable.id,
                set: { data, time_created: p.time_created },
              })
              .run()
          }

          tx.insert(ExternalImportTable)
            .values({
              source: "opencode",
              source_key: sourceKey,
              session_id: sess.id as SessionID,
              source_path: dbPath,
              source_mtime: sess.time_updated,
              time_imported: now,
              message_ids: messageIds,
            })
            .onConflictDoUpdate({
              target: [ExternalImportTable.source, ExternalImportTable.source_key],
              set: { source_mtime: sess.time_updated, time_imported: now, message_ids: messageIds },
            })
            .run()
        }, { label: "session.opencodeImport" })

        if (existing) stats.resynced++
        else stats.imported++
      } catch (e) {
        stats.errors.push(`session ${sess.id}: ${e}`)
      }
    }
  } finally {
    srcDb.close()
  }

  if (stats.imported + stats.resynced > 0 || stats.errors.length > 0)
    log.info("opencode import", { ...stats, errors: stats.errors.length })
  return stats
}

export * as OpencodeImport from "./opencode-import"
