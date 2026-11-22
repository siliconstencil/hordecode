import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { and, desc, eq, gte } from "drizzle-orm"
import { Database } from "@opencode-ai/core/storage"
import type { ProjectID } from "@opencode-ai/project/schema"
import { SessionTable } from "./sql"
import { globalMemoryPath, memoryPath, metaDir, notesPath, projectMemoryKey } from "./checkpoint-paths"

const SYSTEM_TITLES: ReadonlySet<string> = new Set(["Auto Dream", "Auto Distill"])

export type DreamScope = {
  directory: string
  projectKey: string
  sessionIDs: string[]
  checkpointFiles: string[]
  notesFiles: string[]
  memoryFiles: string[]
  block: string
}

/**
 * Build the exact-directory scope for a dream/distill run.
 *
 * The instance directory -- not the legacy project id -- is the isolation key.
 * Non-git directories all map to project id "global"; keying on it would mix
 * unrelated projects. This block is the only session list and memory allowlist
 * the agent is told to use.
 */
export function buildDreamScope(input: { directory: string; projectID: ProjectID; windowDays?: number }) {
  return Effect.gen(function* () {
    const directory = path.resolve(input.directory)
    const windowDays = input.windowDays ?? 7
    const cutoff = Date.now() - windowDays * 24 * 60 * 60 * 1000
    const rows = Database.use((db) =>
      db
        .select({ id: SessionTable.id, title: SessionTable.title })
        .from(SessionTable)
        .where(and(eq(SessionTable.directory, directory), gte(SessionTable.time_created, cutoff)))
        .orderBy(desc(SessionTable.time_created))
        .all(),
    ).filter((row) => !SYSTEM_TITLES.has(row.title))

    const sessionIDs = rows.map((row) => row.id)
    const projectKey = projectMemoryKey({ projectID: input.projectID, directory })
    const checkpointFiles: string[] = []
    const notesFiles: string[] = []

    for (const sid of sessionIDs) {
      const sessionDir = metaDir(sid as never)
      const files = yield* Effect.promise(() => fs.readdir(sessionDir).catch(() => [] as string[]))
      for (const file of files) {
        if (file === "checkpoint.md" || file.startsWith("checkpoint-")) checkpointFiles.push(path.join(sessionDir, file))
        if (file === "notes.md") notesFiles.push(notesPath(sid as never))
      }
    }

    const memoryFiles = [memoryPath(projectKey), globalMemoryPath()]
    const quoted = directory.replaceAll("'", "''")
    const block = [
      "## Scope (code-generated; obey exactly)",
      `Project directory: ${directory}`,
      `Project memory key: ${projectKey}`,
      `Session SQL: session.directory = '${quoted}'`,
      `Session-id SQL: session_id IN (${sessionIDs.map((id) => `'${String(id).replaceAll("'", "''")}'`).join(", ") || "NULL"})`,
      "For inbox use receiver_session_id with the same id list.",
      `Allowed session ids: ${sessionIDs.join(", ") || "(none)"}`,
      `Allowed checkpoint files: ${checkpointFiles.join(", ") || "(none)"}`,
      `Allowed notes files: ${notesFiles.join(", ") || "(none)"}`,
      `Allowed memory files: ${memoryFiles.join(", ")}`,
      "Never glob memory/sessions/*/checkpoint.md; never query a session outside this list.",
    ].join("\n")

    return { directory, projectKey, sessionIDs, checkpointFiles, notesFiles, memoryFiles, block } satisfies DreamScope
  })
}

export * as DreamScope from "./dream-scope"
