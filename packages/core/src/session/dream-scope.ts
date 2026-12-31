import fs from "fs/promises"
import path from "path"
import { Effect } from "effect"
import { and, desc, eq, gte } from "drizzle-orm"
import { Database } from "@opencode-ai/core/storage"
import type { ProjectID } from "@opencode-ai/project/schema"
import { SessionTable } from "./sql"
import { Global } from "@opencode-ai/global"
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
export function buildDreamScope(input: {
  directory: string
  projectID: ProjectID
  windowDays?: number
  // Facts the dream/distill prompts ask for but no tool can supply.
  // Absent on the tool-guard path (memoryScopeFor), which needs only the lists.
  mode?: "manual" | "auto"
  assetDirs?: string[]
}) {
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
    // The prompts ask for a health line (lines / bytes) the agent has no
    // tool to measure; the runtime measures the file once per run.
    const memoryText = input.mode
      ? yield* Effect.promise(() => fs.readFile(memoryPath(projectKey), "utf-8").catch(() => undefined))
      : undefined
    const health =
      memoryText === undefined
        ? "absent"
        : `${memoryText.length === 0 ? 0 : memoryText.replace(/\n$/, "").split("\n").length} lines, ${Buffer.byteLength(memoryText)} bytes`
    // Dream and distill have bash again (MiMo 0.1.12), so the SQL scope
    // lines and the database path are their working inputs.
    const quoted = directory.replaceAll("'", "''")
    const block = [
      "## Scope (code-generated; obey exactly)",
      ...(input.mode
        ? [
            input.mode === "manual"
              ? "Run mode: manual (the user started this run and is watching)"
              : "Run mode: automatic (no user is watching; do not ask questions)",
            `Memory root: ${Global.Path.memory}`,
            `Database: ${Database.Path} (SQLite, read-only)`,
            `Project MEMORY.md health (measured at run start): ${health}`,
          ]
        : []),
      `Project directory: ${directory}`,
      `Project memory key: ${projectKey}`,
      ...(input.assetDirs
        ? [`Asset dirs (Glob and Read only inside these; any other path is refused): ${input.assetDirs.join(", ") || "(none)"}`]
        : []),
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

/** The exact memory paths a dream/distill run may read (and, for the project
 *  directory, write). Separate from DreamScope so the tool guard does not need
 *  the prompt block. */
export type DreamMemoryScope = {
  projectKey: string
  sessionIDs: string[]
  projectDir: string
  globalFile: string
  checkpointFiles: string[]
  notesFiles: string[]
}

const memoryScopeCache = new Map<string, { at: number; scope: DreamMemoryScope }>()
const MEMORY_SCOPE_TTL_MS = 60_000

/**
 * Scope used by the read/write tool guard. Re-derives the same window the
 * prompt uses (dream 7 days, distill 30) from the session directory; the cache
 * keeps a read-heavy run from re-querying and re-listing session dirs per file.
 */
export const memoryScopeFor = Effect.fn("DreamScope.memoryScope")(function* (input: {
  directory: string
  projectID: ProjectID
  agentName: string
}) {
  const key = `${input.agentName}\0${path.resolve(input.directory)}\0${input.projectID}`
  const hit = memoryScopeCache.get(key)
  if (hit && Date.now() - hit.at < MEMORY_SCOPE_TTL_MS) return hit.scope

  const scope = yield* buildDreamScope({
    directory: input.directory,
    projectID: input.projectID,
    windowDays: input.agentName === "distill" ? 30 : 7,
  })
  const value: DreamMemoryScope = {
    projectKey: scope.projectKey,
    sessionIDs: scope.sessionIDs,
    projectDir: path.dirname(memoryPath(scope.projectKey)),
    globalFile: globalMemoryPath(),
    checkpointFiles: scope.checkpointFiles,
    notesFiles: scope.notesFiles,
  }
  memoryScopeCache.set(key, { at: Date.now(), scope: value })
  return value
})

export * as DreamScope from "./dream-scope"
