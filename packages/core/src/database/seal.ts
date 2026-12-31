export * as ArchiveSeal from "./seal"

// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no sealed archive
// months and no automatic backup. Pattern: Codex CLI rollout compression (zstd-3,
// verify, rename) and Litestream snapshot retention (keep N verified, remove the
// oldest only after a newer one verified).
//
// Everything here is file work that may take seconds to minutes (VACUUM INTO of
// the live file, zstd of a month). It runs inside the archive worker
// (archive-worker.ts) so the JS thread that serves the product never blocks on
// it; the catalogue writes that follow stay on the caller's connection.

import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { pipeline } from "node:stream/promises"
import zlib from "node:zlib"
import { openSqlConn } from "./sqlconn"

export const ZSTD_LEVEL = 3

export async function sha256File(file: string) {
  const hash = createHash("sha256")
  await pipeline(fs.createReadStream(file), hash)
  return hash.digest("hex")
}

function zstdCompress() {
  return zlib.createZstdCompress({ params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL } })
}

// Bytes written between two data syncs of the compressed output, and the pause after each sync.
export const COMPRESS_SYNC_BYTES = 32 * 1024 * 1024
export const COMPRESS_SYNC_GAP_MS = 5

// The output is synced in bounded steps with a short pause after each, so the kernel never flushes
// gigabytes of dirty pages at once: one final fsync of a 2 GB backup held a concurrent writer's commit
// for 100 ms (measured on an 8.1 GB copy). Same bounded-step pacing as the cold move and restore.
export async function compressFile(source: string, target: string) {
  const out = await fs.promises.open(target, "w", 0o600)
  try {
    let dirty = 0
    const input = fs.createReadStream(source).pipe(zstdCompress())
    for await (const chunk of input as AsyncIterable<Buffer>) {
      let offset = 0
      while (offset < chunk.length) offset += (await out.write(chunk, offset, chunk.length - offset)).bytesWritten
      dirty += chunk.length
      if (dirty >= COMPRESS_SYNC_BYTES) {
        await out.datasync()
        dirty = 0
        await new Promise((resolve) => setTimeout(resolve, COMPRESS_SYNC_GAP_MS))
      }
    }
    await out.sync()
  } finally {
    await out.close()
  }
}

export async function decompressFile(source: string, target: string) {
  await pipeline(fs.createReadStream(source), zlib.createZstdDecompress(), fs.createWriteStream(target, { mode: 0o600 }))
}

// sha256 of the decompressed stream without writing it to disk.
export async function sha256OfCompressed(source: string) {
  const hash = createHash("sha256")
  await pipeline(fs.createReadStream(source), zlib.createZstdDecompress(), hash)
  return hash.digest("hex")
}

export function decompressFileSync(source: string, target: string) {
  fs.writeFileSync(target, zlib.zstdDecompressSync(fs.readFileSync(source)), { mode: 0o600 })
}

function removeQuiet(file: string) {
  try {
    fs.rmSync(file, { force: true })
  } catch {}
}

export type SealRecord = {
  file: string
  rawSha256: string
  rawBytes: number
  zstSha256: string
  zstBytes: number
  at: number
  check: string
}

export function sealRecordPath(zst: string) {
  return `${zst}.json`
}

export function readSealRecord(zst: string): SealRecord | undefined {
  try {
    const record = JSON.parse(fs.readFileSync(sealRecordPath(zst), "utf8")) as SealRecord
    if (fs.statSync(zst).size !== record.zstBytes) return undefined
    return record
  } catch {
    return undefined
  }
}

// Seal one closed month file: VACUUM INTO a compact copy, integrity check, zstd-3,
// verify the compressed stream decodes to the same sha256, then rename into place.
// The raw file is left for the caller to remove after the catalogue commit.
// Every step writes to a temporary name first, so a kill at any point leaves the
// raw file as the only authoritative copy.
export async function sealFile(raw: string, now = Date.now()): Promise<SealRecord> {
  try {
    return await seal(raw, now)
  } catch (error) {
    // A full disk ends here: the copies would keep it full until the next attempt.
    removeQuiet(`${raw}.seal-tmp`)
    removeQuiet(`${raw}.zst.tmp`)
    throw error
  }
}

async function seal(raw: string, now: number): Promise<SealRecord> {
  const zst = `${raw}.zst`
  const compact = `${raw}.seal-tmp`
  const tmpZst = `${zst}.tmp`
  removeQuiet(compact)
  removeQuiet(tmpZst)
  const source = openSqlConn(raw, { readonly: true })
  try {
    source.run(`VACUUM INTO ?`, compact)
  } finally {
    source.close()
  }
  try {
    fs.chmodSync(compact, 0o600)
  } catch {}
  let check = ""
  const copy = openSqlConn(compact, { readonly: true })
  try {
    check = copy.all<{ integrity_check: string }>("PRAGMA integrity_check").map((row) => row.integrity_check).join("; ")
  } finally {
    copy.close()
  }
  if (check !== "ok") {
    removeQuiet(compact)
    throw new Error(`seal integrity_check failed for ${raw}: ${check}`)
  }
  const rawSha256 = await sha256File(compact)
  const rawBytes = fs.statSync(compact).size
  await compressFile(compact, tmpZst)
  const decoded = await sha256OfCompressed(tmpZst)
  if (decoded !== rawSha256) {
    removeQuiet(tmpZst)
    removeQuiet(compact)
    throw new Error(`seal verify failed for ${raw}: decoded sha256 differs`)
  }
  const record: SealRecord = {
    file: path.basename(zst),
    rawSha256,
    rawBytes,
    zstSha256: await sha256File(tmpZst),
    zstBytes: fs.statSync(tmpZst).size,
    at: now,
    check,
  }
  fs.writeFileSync(`${sealRecordPath(zst)}.tmp`, JSON.stringify(record, null, 2), { mode: 0o600 })
  fs.renameSync(`${sealRecordPath(zst)}.tmp`, sealRecordPath(zst))
  fs.renameSync(tmpZst, zst)
  removeQuiet(compact)
  return record
}

// Re-check an existing .zst against its record (resume after a kill between the
// rename and the catalogue commit).
export async function verifySealed(zst: string) {
  const record = readSealRecord(zst)
  if (!record) return false
  return (await sha256OfCompressed(zst)) === record.rawSha256
}

export type BackupEntry = {
  file: string
  bytes: number
  sha256: string
  rawSha256: string
  rawBytes: number
  at: number
  check: string
  counts: Record<string, number>
  hotBytes: number
}

export type BackupIndex = { backups: BackupEntry[] }

export function backupDir(filename: string) {
  const base = filename.endsWith(".db") ? filename.slice(0, -3) : filename
  return `${base}-backup`
}

export function backupIndexPath(filename: string) {
  return path.join(backupDir(filename), "backups.json")
}

export function readBackupIndex(filename: string): BackupIndex {
  try {
    const index = JSON.parse(fs.readFileSync(backupIndexPath(filename), "utf8")) as BackupIndex
    return { backups: Array.isArray(index.backups) ? index.backups : [] }
  } catch {
    return { backups: [] }
  }
}

// Verified backups whose file still exists with the recorded size, newest first.
export function verifiedBackups(filename: string) {
  return readBackupIndex(filename)
    .backups.filter((entry) => {
      if (entry.check !== "ok") return false
      try {
        return fs.statSync(path.join(backupDir(filename), entry.file)).size === entry.bytes
      } catch {
        return false
      }
    })
    .sort((a, b) => b.at - a.at)
}

const COUNT_TABLES = ["session", "message", "part"] as const

function counts(file: string) {
  const db = openSqlConn(file, { readonly: true })
  try {
    db.exec("PRAGMA busy_timeout = 5000")
    const result: Record<string, number> = {}
    for (const table of COUNT_TABLES) result[table] = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)?.n ?? 0
    return result
  } finally {
    db.close()
  }
}

function stamp(now: number) {
  const d = new Date(now)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}-${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`
}

export function backupRawPath(filename: string, now: number) {
  return path.join(backupDir(filename), `hordecode-${stamp(now)}.db`)
}

// Interval of the copy-target syncs below.
export const COPY_SYNC_MS = 100

// VACUUM INTO is one statement and cannot yield, and SQLite syncs its target once at the end: on an 8.1 GB
// copy that single flush held a concurrent writer's commit for 123 ms. While the archive worker copies, the
// host thread data-syncs the growing target every COPY_SYNC_MS, so dirty pages are written in bounded steps.
// Only the target is opened here, never the source database (closing an fd of the source would drop
// SQLite's POSIX locks). Returns a stop function.
export function syncWhileCopying(target: string, intervalMs = COPY_SYNC_MS) {
  let stopped = false
  let running = false
  const tick = async () => {
    if (stopped || running) return
    running = true
    try {
      const handle = await fs.promises.open(target, "r")
      try {
        await handle.datasync()
      } finally {
        await handle.close()
      }
    } catch {
      // Not created yet, or already renamed or removed: nothing to sync.
    } finally {
      running = false
    }
  }
  const timer = setInterval(() => void tick(), intervalMs)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
  }
}

// Automatic verified backup: VACUUM INTO (a read on the source; writers keep
// going), quick_check, row counts inside the bounds of the source before and
// after the copy (a live writer may add rows meanwhile), sha256, zstd-3, verify the
// stream, record. Keeps `keep` verified backups; the oldest is removed only after
// the new one verified.
export async function backup(filename: string, input?: { now?: number; keep?: number; target?: string }) {
  const now = input?.now ?? Date.now()
  const keep = Math.max(1, input?.keep ?? 2)
  const dir = input?.target ? path.dirname(input.target) : backupDir(filename)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const raw = input?.target ?? backupRawPath(filename, now)
  if (fs.existsSync(raw) || fs.existsSync(`${raw}.zst`)) throw new Error(`backup target exists: ${raw}`)
  const before = counts(filename)
  const hotBytes = fs.statSync(filename).size
  const source = openSqlConn(filename)
  try {
    source.exec("PRAGMA busy_timeout = 5000")
    source.run(`VACUUM INTO ?`, raw)
  } finally {
    source.close()
  }
  const after = counts(filename)
  try {
    fs.chmodSync(raw, 0o600)
  } catch {}
  const copy = openSqlConn(raw, { readonly: true })
  let check = ""
  try {
    check = copy.all<{ quick_check: string }>("PRAGMA quick_check").map((row) => row.quick_check).join("; ")
  } finally {
    copy.close()
  }
  const copied = counts(raw)
  for (const table of COUNT_TABLES) {
    const low = Math.min(before[table]!, after[table]!)
    const high = Math.max(before[table]!, after[table]!)
    if (copied[table]! < low || copied[table]! > high) check = `${check}; ${table} rows ${copied[table]} outside ${low}..${high}`
  }
  if (check !== "ok") {
    removeQuiet(raw)
    throw new Error(`backup check failed: ${check}`)
  }
  const rawSha256 = await sha256File(raw)
  const rawBytes = fs.statSync(raw).size
  const zst = `${raw}.zst`
  await compressFile(raw, `${zst}.tmp`)
  if ((await sha256OfCompressed(`${zst}.tmp`)) !== rawSha256) {
    removeQuiet(`${zst}.tmp`)
    removeQuiet(raw)
    throw new Error("backup verify failed: decoded sha256 differs")
  }
  fs.renameSync(`${zst}.tmp`, zst)
  removeQuiet(raw)
  const entry: BackupEntry = {
    file: path.basename(zst),
    bytes: fs.statSync(zst).size,
    sha256: await sha256File(zst),
    rawSha256,
    rawBytes,
    at: now,
    check,
    counts: copied,
    hotBytes,
  }
  if (input?.target) return { entry, removed: [] as string[] }
  const index = readBackupIndex(filename)
  index.backups.push(entry)
  // Rotation: the one place upkeep removes a file, a backup superseded by `keep`
  // newer verified backups.
  const verified = index.backups.filter((item) => item.check === "ok").sort((a, b) => b.at - a.at)
  const removed: string[] = []
  for (const old of verified.slice(keep)) {
    removeQuiet(path.join(dir, old.file))
    removed.push(old.file)
  }
  index.backups = index.backups.filter((item) => !removed.includes(item.file))
  fs.writeFileSync(`${backupIndexPath(filename)}.tmp`, JSON.stringify(index, null, 2), { mode: 0o600 })
  fs.renameSync(`${backupIndexPath(filename)}.tmp`, backupIndexPath(filename))
  return { entry, removed }
}

// Remove leftovers of a killed seal or backup (temporary names only).
export function cleanTemp(dir: string) {
  try {
    for (const name of fs.readdirSync(dir))
      if (
        name.endsWith(".seal-tmp") ||
        name.endsWith(".zst.tmp") ||
        name.endsWith(".json.tmp") ||
        // A raw backup copy left by a kill before its compression finished.
        /^hordecode-\d{8}-\d{6}\.db$/.test(name)
      )
        removeQuiet(path.join(dir, name))
  } catch {}
}
