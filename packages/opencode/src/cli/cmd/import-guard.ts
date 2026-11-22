import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { FSUtil } from "@opencode-ai/core/fs-util"
import type { Session } from "@/session/session"
import { sessionInDirectory } from "@/session/session-scope"
import type { SessionID } from "@/session/schema"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import { fail } from "../effect-cmd"
import { ImportCommand } from "./import"

// SX3: opencode 1.19.6 packages/opencode/src/cli/cmd/import.ts:72-77 upserts on
// the global id and rewrites project/directory/path, so importing a file whose
// id already lives elsewhere moved that session. Keep one directory: refuse the
// move, change no row.
export function importConflict(
  existing: Session.Info | undefined,
  directory: string,
  parent: (id: SessionID) => Effect.Effect<Session.Info | undefined>,
) {
  if (!existing) return Effect.succeed(false)
  return sessionInDirectory(existing, directory, parent).pipe(Effect.map((inScope) => !inScope))
}

type Row = { directory: string; parent_id: string | null }

const asInfo = (row: Row | undefined) =>
  row ? ({ directory: row.directory, parentID: row.parent_id ?? undefined } as unknown as Session.Info) : undefined

export const checkImportTarget = (file: string) =>
  Effect.gen(function* () {
    if (file.startsWith("http://") || file.startsWith("https://")) return
    const fs = yield* FSUtil.Service
    const data = yield* fs.readJson(file).pipe(Effect.option)
    if (Option.isNone(data)) return
    const info = (data.value as { info?: { id?: unknown } } | null)?.info
    const id = typeof info?.id === "string" ? info.id : undefined
    if (!id) return

    const { db } = yield* Database.Service
    const lookup = (sessionID: SessionID) =>
      db
        .select({ directory: SessionTable.directory, parent_id: SessionTable.parent_id })
        .from(SessionTable)
        .where(eq(SessionTable.id, sessionID))
        .get()
        .pipe(
          Effect.orDie,
          Effect.map((row) => asInfo(row as Row | undefined)),
        )

    const existing = yield* lookup(id as SessionID)
    const conflict = yield* importConflict(existing, process.cwd(), lookup)
    if (!conflict) return
    return yield* fail(`Session ${id} already exists in another directory; refusing to import`)
  })

// SX3: cli/cmd/import.ts is PARITY, so the guard is a preflight wrapper
// registered from the FORK_DELTA index.ts. The original handler runs unchanged
// after the check, so same-directory imports keep today's behavior.
export const ImportIsolatedCommand = {
  ...ImportCommand,
  async handler(rawArgs: Parameters<typeof ImportCommand.handler>[0]) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    await AppRuntime.runPromise(checkImportTarget((rawArgs as { file: string }).file))
    return ImportCommand.handler(rawArgs)
  },
}
