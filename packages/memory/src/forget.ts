import { Effect } from "effect"
import { sql } from "drizzle-orm"
import path from "path"
import { createHash, randomUUID } from "crypto"
import * as fs from "fs/promises"
import type { Database } from "@opencode-ai/core/database/database"
import { MemoryFtsTable } from "./fts.sql"
import { assertInsideRoot } from "./paths"
import { ensureGcTombstones } from "./reconcile"

export type ForgetMode = "archive" | "hard"

export type ForgetResult = {
  id: number
  mode: ForgetMode
  path: string
  scope: string
  scope_id: string
  type: string
  bytes: number
  archived_path?: string
  sidecar_path?: string
  file_missing: boolean
  dry_run: boolean
}

/**
 * Scope policy for one row. The current project and the current session tree are
 * always allowed; global, foreign project and foreign session rows need an
 * explicit confirm_foreign. Episodic and cc rows are refused in v1.
 */
export function assertForgetAllowed(input: {
  id: number
  row: { scope: string; scope_id: string }
  projectKey: string
  sessionIDs: readonly string[]
  confirmForeign: boolean
}) {
  if (input.row.scope === "episodic")
    throw new Error(`memory_forget: id ${input.id} is episodic; episodic rows are not removable in v1`)
  if (input.row.scope === "cc")
    throw new Error(`memory_forget: id ${input.id} is a cc row; cc memory is read-only from this tool`)
  if (input.row.scope === "projects" && input.row.scope_id === input.projectKey) return
  if (input.row.scope === "sessions" && input.sessionIDs.includes(input.row.scope_id)) return
  if (input.row.scope !== "global" && input.row.scope !== "projects" && input.row.scope !== "sessions")
    throw new Error(`memory_forget: id ${input.id} has unsupported scope "${input.row.scope}"`)
  if (!input.confirmForeign)
    throw new Error(
      `memory_forget: id ${input.id} is outside the current project and session (scope=${input.row.scope}); ` +
        "pass confirm_foreign=true to remove it",
    )
}

/**
 * File-first removal. The row is deleted only after the file is moved (archive)
 * or unlinked (hard). The archive file ends in `.md.archived`, so the reconcile
 * walk (which only collects `.md$`) never indexes it again.
 */
export const forgetMemory = Effect.fn("Memory.forget")(function* (input: {
  db: Database.Interface["db"]
  root: string
  invalidateVector?: (id: string) => void
  id: number
  mode?: ForgetMode
  dryRun?: boolean
  reason?: string
  confirmForeign?: boolean
  projectKey: string
  sessionIDs: readonly string[]
  agent: string
  sessionID: string
}) {
  if (typeof input.id !== "number" || !Number.isInteger(input.id))
    return yield* Effect.fail(new Error("memory_forget: id must be a single integer"))
  const mode = input.mode ?? "archive"
  if (mode !== "archive" && mode !== "hard")
    return yield* Effect.fail(new Error(`memory_forget: invalid mode ${JSON.stringify(input.mode)}`))

  const row = yield* input.db
    .select({
      id: MemoryFtsTable.id,
      path: MemoryFtsTable.path,
      scope: MemoryFtsTable.scope,
      scope_id: MemoryFtsTable.scope_id,
      type: MemoryFtsTable.type,
      fingerprint: MemoryFtsTable.fingerprint,
    })
    .from(MemoryFtsTable)
    .where(sql`${MemoryFtsTable.id} = ${input.id}`)
    .get()
    .pipe(Effect.orDie)
  if (!row) return yield* Effect.fail(new Error(`memory_forget: id ${input.id} not found`))

  yield* Effect.try({
    try: () =>
      assertForgetAllowed({
        id: row.id,
        row: { scope: row.scope, scope_id: row.scope_id },
        projectKey: input.projectKey,
        sessionIDs: input.sessionIDs,
        confirmForeign: input.confirmForeign ?? false,
      }),
    catch: (error) => error as Error,
  })
  yield* Effect.try({ try: () => assertInsideRoot(input.root, row.path), catch: (error) => error as Error })

  const stat = yield* Effect.tryPromise({
    try: () => fs.stat(row.path),
    catch: (error) => error as NodeJS.ErrnoException,
  }).pipe(
    Effect.catch((error) => (error.code === "ENOENT" ? Effect.succeed(undefined) : Effect.fail(error))),
  )
  const bytes = stat?.size ?? 0
  const summary = {
    id: row.id,
    mode,
    path: row.path,
    scope: row.scope,
    scope_id: row.scope_id,
    type: row.type,
    bytes,
    file_missing: !stat,
    dry_run: input.dryRun ?? false,
  }
  if (input.dryRun) return summary

  let archived_path: string | undefined
  let sidecar_path: string | undefined
  if (stat && mode === "archive") {
    const archiveDir = path.join(input.root, ".archive", randomUUID())
    archived_path = path.join(archiveDir, `${path.basename(row.path)}.archived`)
    sidecar_path = path.join(archiveDir, "metadata.json")
    const body = yield* Effect.tryPromise({
      try: () => fs.readFile(row.path),
      catch: (error) => error as Error,
    })
    const sha256 = createHash("sha256").update(body).digest("hex")
    yield* Effect.tryPromise({
      try: () =>
        fs.mkdir(archiveDir, { recursive: true }).then(() => fs.rename(row.path, archived_path as string)),
      catch: (error) => error as Error,
    })
    yield* Effect.tryPromise({
      try: () =>
        fs.writeFile(
          sidecar_path as string,
          JSON.stringify(
            {
              id: row.id,
              path: row.path,
              archived_path,
              scope: row.scope,
              scope_id: row.scope_id,
              type: row.type,
              fingerprint: row.fingerprint,
              bytes,
              sha256,
              archived_at: new Date().toISOString(),
              agent: input.agent,
              session_id: input.sessionID,
              reason: input.reason ?? null,
            },
            null,
            2,
          ) + "\n",
          "utf8",
        ),
      catch: (error) => error as Error,
    })
  }
  if (stat && mode === "hard")
    yield* Effect.tryPromise({
      try: () => fs.unlink(row.path),
      catch: (error) => error as Error,
    })

  yield* input.db.run(sql`DELETE FROM memory_fts WHERE id = ${row.id}`).pipe(Effect.orDie)
  yield* input.db.run(sql`DELETE FROM memory_entities WHERE memory_id = ${row.id}`).pipe(Effect.orDie)
  yield* ensureGcTombstones(input.db)
  yield* input.db.run(sql`DELETE FROM memory_gc_tombstones WHERE path = ${row.path}`).pipe(Effect.orDie)
  input.invalidateVector?.(String(row.id))

  return { ...summary, archived_path, sidecar_path, file_missing: summary.file_missing, dry_run: false }
})
