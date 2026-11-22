import { Database } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import fs from "node:fs"

// DBX: one native handle per file per process. The Effect client reuses it, so a
// legacy sync write can never busy-wait behind an Effect transaction on a second
// SQLite connection.
const natives = new Map<string, { db: Database; refs: number; owner: boolean }>()

function entry(path: string) {
  const existing = natives.get(path)
  if (existing) {
    existing.refs++
    return existing
  }
  const db = new Database(path, { create: true })
  const created = { db, refs: 1, owner: false }
  natives.set(path, created)
  return created
}

export function native(path: string) {
  // DBX: a :memory: database is private to its connection; caching it would
  // leak state between tests that expect a fresh one.
  if (path === ":memory:") return new Database(":memory:", { create: true })
  const current = entry(path)
  current.owner = true
  return current.db
}

// DBX: an Effect layer borrows the owner's handle; a close() while a layer is
// live only drops the owner reference, so the layer keeps a working connection.
export function borrow(path: string) {
  const current = natives.get(path)
  if (!current) return undefined
  try {
    current.db.run("SELECT 1")
  } catch {
    return undefined
  }
  current.refs++
  return {
    db: current.db,
    release: () => {
      current.refs--
      if (current.refs > 0) return
      if (current.owner) return
      current.db.close()
      natives.delete(path)
    },
  }
}

// DBX: drop the legacy owner reference; a borrowed Effect layer keeps the handle
// open until its own release.
export function releaseOwner(path: string) {
  const existing = natives.get(path)
  if (!existing) return
  // DBX: the test harness resets per file and must release the file handle even
  // if a stale layer reference remains, or the next file waits on its lock.
  if (process.env.NODE_ENV === "test") {
    try {
      existing.db.close()
    } catch {}
    natives.delete(path)
    return
  }
  if (existing.owner) {
    existing.owner = false
    existing.refs--
  }
  if (existing.refs > 0) return
  existing.db.close()
  natives.delete(path)
}

export function init(path: string) {
  const sqlite = native(path)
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
