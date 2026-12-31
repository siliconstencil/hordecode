import { Database } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import fs from "node:fs"

export function init(path: string) {
  const sqlite = new Database(path, { create: true })
  // A new empty file is created INCREMENTAL so idle upkeep can reclaim free pages
  // without a full VACUUM. Must run before the first table or journal_mode write.
  // Upstream opencode v1.19.6 storage/db.bun.ts and MiMo v0.1.11 storage/db.ts never set auto_vacuum.
  // The probe can hit SQLITE_BUSY while a concurrent first starter writes the header; then skip it.
  try {
    if (path === ":memory:" || (sqlite.query("PRAGMA page_count").get() as { page_count: number } | null)?.page_count === 0)
      sqlite.run("PRAGMA auto_vacuum = INCREMENTAL")
  } catch {}
  const db = drizzle({ client: sqlite })
  // Tighten DB file permissions to owner-only (0600). Best-effort: ignore if
  // path is :memory: or chmod is unavailable (e.g. on some CI filesystems).
  if (path !== ":memory:") {
    try {
      fs.chmodSync(path, 0o600)
    } catch {}
  }
  return db
}
