import fs from "fs/promises"
import path from "path"
import { Log } from "@opencode-ai/core/util"

const log = Log.create({ service: "skill.prune" })

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

// Hordecode own design; MiMo 0.1.11 skill/builtin/extract.ts:72 never prunes its per-version
// extraction dirs and opencode 2.2.5 has no versioned-cache cleanup helper to reuse.
// Removes the per-version extraction dirs an upgrade leaves behind. Only direct children of
// `parent` named like a version are candidates (never `current`, `local`, other names, files or
// symlinks). The most recently extracted other version stays as a rollback, and a dir holding a
// file modified after its own marker (a user edit) stays too. Called only after a fresh
// extraction, and never a version that a running process used in the last two days: with three versions open
// each one removed the folders the others were reading. Every failure is logged and swallowed so extraction never
// fails or waits on it.
const USED = ".used"
const USED_REFRESH_MS = 60 * 60 * 1000
const USED_KEEP_MS = 48 * 60 * 60 * 1000

/** Notes that this version is in use, at most one write per hour. Called on every skill scan, so once per turn. */
export async function markVersionUsed(dir: string) {
  const file = path.join(dir, USED)
  const info = await fs.lstat(file).catch(() => undefined)
  if (info && Date.now() - info.mtimeMs < USED_REFRESH_MS) return
  await fs.writeFile(file, "").catch((error) => log.debug("could not note the version in use", { dir, error }))
}

export async function pruneStaleVersions(parent: string, current: string) {
  await prune(parent, current).catch((error) => log.warn("prune stale bundle versions failed", { parent, error }))
}

async function prune(parent: string, current: string) {
  // A dev build (`local`) re-extracts whenever the bundle changes and would otherwise remove
  // dirs an installed release is still reading; only a release version prunes.
  if (!VERSION.test(current)) return
  const entries = await fs.readdir(parent, { withFileTypes: true })
  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && entry.name !== current && VERSION.test(entry.name))
      .map(async (entry) => {
        const dir = path.join(parent, entry.name)
        const files = await fs.readdir(dir).catch(() => [] as string[])
        const markers = await Promise.all(
          files
            .filter((name) => name.startsWith(".extracted-"))
            .map((name) => fs.lstat(path.join(dir, name)).then((info) => info.mtimeMs)),
        ).catch(() => [] as number[])
        const marker = markers.length ? Math.max(...markers) : undefined
        return { dir, marker, recent: marker ?? (await fs.lstat(dir)).mtimeMs }
      }),
  )
  // The rollback is the newest fully extracted version; a dir without a marker never takes its place.
  const rollback = candidates.filter((c) => c.marker !== undefined).toSorted((a, b) => b.recent - a.recent)[0]
  await Promise.all(
    candidates
      .filter((candidate) => candidate !== rollback)
      .map(async (candidate) => {
        if (candidate.marker === undefined) return log.info("kept bundle version without marker", { dir: candidate.dir })
        const used = await fs.lstat(path.join(candidate.dir, USED)).catch(() => undefined)
        if (used && Date.now() - used.mtimeMs < USED_KEEP_MS)
          return log.info("kept bundle version in use", { dir: candidate.dir })
        if (await editedAfter(candidate.dir, candidate.marker))
          return log.warn("kept bundle version with user edits", { dir: candidate.dir })
        await fs.rm(candidate.dir, { recursive: true, force: true })
        log.info("pruned stale bundle version", { dir: candidate.dir })
      }),
  )
}

async function editedAfter(dir: string, marker: number): Promise<boolean> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const edited = await Promise.all(
    entries.filter((entry) => entry.name !== USED).map(async (entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return editedAfter(full, marker)
      return (await fs.lstat(full)).mtimeMs > marker
    }),
  )
  return edited.some(Boolean)
}
