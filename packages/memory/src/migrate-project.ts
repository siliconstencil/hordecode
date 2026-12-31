import path from "path"
import * as fs from "fs/promises"
import { createHash, randomUUID } from "crypto"
import { and, eq, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "@opencode-ai/core/database/database"
import { MemoryFtsTable } from "./fts.sql"
import { assertInsideRoot, assertSegment } from "./paths"
import { ensureGcTombstones, reconcileMemory } from "./reconcile"

export type MigrateProjectMemoryInput = {
  db: Database.Interface["db"]
  root: string
  oldID: string
  newID: string
  dryRun?: boolean
  cc?: string
}

type FileMove = {
  from: string
  to: string
  bytes: number
  collision: boolean
  action: "copy" | "reuse" | "suffix"
}

type RowMove = {
  id: number
  from: string
  to: string
  type: string
  fingerprint: string
}

export type MigrateProjectMemoryResult = {
  dry_run: boolean
  old_id: string
  new_id: string
  files: FileMove[]
  rows: RowMove[]
  collisions: Array<{ from: string; to: string }>
  bytes: number
  archived_path?: string
  sidecar_path?: string
  reconciled?: { indexed: number; pruned: number; backfilled: number }
}

async function sha256(file: string) {
  return createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex")
}

async function walkFiles(dir: string, base = dir): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [] as import("fs").Dirent[]
    throw e
  })
  const out: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await walkFiles(full, base)))
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function relativeInside(dir: string, file: string) {
  const rel = path.relative(dir, file)
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined
  return rel
}

function suffixCandidates(target: string, oldID: string) {
  const short = oldID.slice(0, 8)
  const ext = path.extname(target)
  const base = target.slice(0, target.length - ext.length)
  return { base: `${base}-history-${short}`, ext }
}

async function chooseSuffix(target: string, oldID: string, sourceHash: string, occupied: Set<string>) {
  const { base, ext } = suffixCandidates(target, oldID)
  for (let n = 1; ; n++) {
    const candidate = path.join(`${base}${n === 1 ? "" : `-${n}`}${ext}`)
    if (occupied.has(candidate)) continue
    try {
      const stat = await fs.stat(candidate)
      if (!stat.isFile()) continue
      if ((await sha256(candidate)) === sourceHash) return { path: candidate, reuse: true }
      continue
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { path: candidate, reuse: false }
      throw e
    }
  }
}

async function copyFile(source: string, target: string) {
  await fs.mkdir(path.dirname(target), { recursive: true })
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.tmp-${randomUUID()}`)
  try {
    await fs.copyFile(source, tmp)
    await fs.rename(tmp, target)
  } catch (e) {
    await fs.rm(tmp, { force: true })
    throw e
  }
}

export async function migrateProjectMemoryKey(input: MigrateProjectMemoryInput): Promise<MigrateProjectMemoryResult> {
  const root = path.resolve(input.root)
  const { oldID, newID } = input
  if (oldID === newID) throw new Error("project memory migration: old and new ids are equal")
  if (oldID === "global" || newID === "global")
    throw new Error("project memory migration: global is not a project id")
  assertSegment(oldID, "old project id")
  assertSegment(newID, "new project id")

  const oldDir = path.join(root, "projects", oldID)
  const newDir = path.join(root, "projects", newID)
  assertInsideRoot(root, oldDir)
  assertInsideRoot(root, newDir)

  const sourceFiles = await walkFiles(oldDir)
  const occupied = new Set(
    (
      await Effect.runPromise(
        input.db
          .select({ path: MemoryFtsTable.path })
          .from(MemoryFtsTable)
          .where(sql`${MemoryFtsTable.path} LIKE ${newDir + "/%"}`)
          .all(),
      )
    ).map((row) => row.path),
  )

  const oldRows = await Effect.runPromise(
    input.db
      .select({
        id: MemoryFtsTable.id,
        path: MemoryFtsTable.path,
        type: MemoryFtsTable.type,
        fingerprint: MemoryFtsTable.fingerprint,
      })
      .from(MemoryFtsTable)
      .where(and(eq(MemoryFtsTable.scope, "projects"), eq(MemoryFtsTable.scope_id, oldID)))
      .all(),
  )
  const oldRels = new Set(
    oldRows
      .map((row) => relativeInside(oldDir, row.path))
      .filter((rel): rel is string => Boolean(rel)),
  )

  const files: FileMove[] = []
  const byRel = new Map<string, string>()
  for (const source of sourceFiles) {
    const rel = relativeInside(oldDir, source)
    if (!rel) continue
    const bytes = (await fs.stat(source)).size
    const sourceHash = await sha256(source)
    const candidate = path.join(newDir, rel)
    const occupiedTarget = occupied.has(candidate)
    const hasOldRow = oldRels.has(rel)
    let target = candidate
    let action: FileMove["action"] = "copy"
    let collision = occupiedTarget

    // When the old row is already gone, the file at the candidate may be the
    // copy from a run that crashed before the archive step. Reuse it instead of
    // creating a second history-suffixed copy.
    if (!occupiedTarget || !hasOldRow) {
      try {
        const stat = await fs.stat(candidate)
        if (stat.isFile() && (await sha256(candidate)) === sourceHash) {
          action = "reuse"
          collision = false
        } else collision = true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
      }
    }

    if (collision) {
      const suffix = await chooseSuffix(candidate, oldID, sourceHash, occupied)
      target = suffix.path
      action = suffix.reuse ? "reuse" : "suffix"
    }

    occupied.add(target)
    byRel.set(rel, target)
    files.push({ from: source, to: target, bytes, collision, action })
  }

  const rows: RowMove[] = oldRows.map((row) => {
    const rel = relativeInside(oldDir, row.path)
    let target = rel ? byRel.get(rel) : undefined
    if (!target && rel) target = path.join(newDir, rel)
    if (!target) target = row.path
    if (rel && !byRel.has(rel) && occupied.has(target)) {
      const { base, ext } = suffixCandidates(target, oldID)
      let n = 1
      while (occupied.has(path.join(`${base}${n === 1 ? "" : `-${n}`}${ext}`))) n++
      target = path.join(`${base}${n === 1 ? "" : `-${n}`}${ext}`)
      occupied.add(target)
    }
    return { id: row.id, from: row.path, to: target, type: row.type, fingerprint: row.fingerprint }
  })

  const collisions = files.filter((file) => file.collision).map((file) => ({ from: file.from, to: file.to }))
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0)
  const result: MigrateProjectMemoryResult = {
    dry_run: input.dryRun !== false,
    old_id: oldID,
    new_id: newID,
    files,
    rows,
    collisions,
    bytes,
  }

  if (result.dry_run) return result
  if (files.length === 0 && rows.length === 0) return result

  for (const file of files) {
    if (file.action === "copy" || file.action === "suffix") await copyFile(file.from, file.to)
    const targetHash = await sha256(file.to)
    if (targetHash !== (await sha256(file.from)))
      throw new Error(`project memory migration: hash mismatch for ${file.to}`)
  }

  // A crash after the row commit but before the archive would let the next
  // ordinary reconcile re-index the old files under oldID. Tombstone those
  // paths first so they stay out of the index until the archive moves them.
  await Effect.runPromise(ensureGcTombstones(input.db))
  for (const file of files) {
    const stat = await fs.stat(file.from)
    await Effect.runPromise(
      input.db.run(
        sql`INSERT OR REPLACE INTO memory_gc_tombstones (path, fingerprint, removed_at) VALUES (${file.from}, ${`${stat.size}-${stat.mtimeMs}`}, ${Date.now()})`,
      ),
    )
  }

  await Effect.runPromise(
    input.db.transaction((tx) =>
      Effect.gen(function* () {
        for (const row of rows) {
          yield* tx
            .update(MemoryFtsTable)
            .set({ scope_id: newID, path: row.to })
            .where(eq(MemoryFtsTable.id, row.id))
            .run()
        }
      }),
      { label: "memory.migrateProject" },
    ),
  )

  const remaining = await Effect.runPromise(
    input.db
      .select({ id: MemoryFtsTable.id })
      .from(MemoryFtsTable)
      .where(and(eq(MemoryFtsTable.scope, "projects"), eq(MemoryFtsTable.scope_id, oldID)))
      .all(),
  )
  if (remaining.length > 0)
    throw new Error(`project memory migration: ${remaining.length} row(s) still reference ${oldID}`)
  for (const row of rows) {
    const indexed = await Effect.runPromise(
      input.db
        .select({ path: MemoryFtsTable.path })
        .from(MemoryFtsTable)
        .where(eq(MemoryFtsTable.id, row.id))
        .get(),
    )
    if (indexed?.path !== row.to)
      throw new Error(`project memory migration: row ${row.id} path is ${indexed?.path}, expected ${row.to}`)
  }

  const oldDirExists = await fs.stat(oldDir).then(
    (stat) => stat.isDirectory(),
    (e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return false
      throw e
    },
  )
  if (oldDirExists) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-")
    const archiveParent = path.join(root, ".archive")
    let archived = path.join(archiveParent, `migrate-${oldID}-${stamp}`)
    if (await fs.stat(archived).then(() => true, () => false))
      archived = path.join(archiveParent, `migrate-${oldID}-${stamp}-${randomUUID().slice(0, 8)}`)
    await fs.mkdir(archiveParent, { recursive: true })
    await fs.rename(oldDir, archived)
    const sidecar = path.join(archived, "metadata.json")
    await fs.writeFile(
      sidecar,
      JSON.stringify(
        {
          old_id: oldID,
          new_id: newID,
          archived_from: oldDir,
          archived_to: archived,
          archived_at: new Date().toISOString(),
          files,
          rows,
        },
        null,
        2,
      ) + "\n",
      "utf8",
    )
    result.archived_path = archived
    result.sidecar_path = sidecar
  }

  result.reconciled = await Effect.runPromise(reconcileMemory({ hordecode: root, cc: input.cc }, input.db))
  return result
}
