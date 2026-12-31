import { DatabaseSync } from "node:sqlite"
import { drizzle } from "drizzle-orm/node-sqlite"
import fs from "node:fs"

export function init(path: string) {
  const sqlite = new DatabaseSync(path)
  // A new empty file is created INCREMENTAL; see storage/db.bun.ts.
  // Upstream opencode v1.19.6 storage/db.node.ts never sets auto_vacuum.
  try {
    if ((sqlite.prepare("PRAGMA page_count").get() as { page_count: number } | undefined)?.page_count === 0)
      sqlite.exec("PRAGMA auto_vacuum = INCREMENTAL")
  } catch {}
  const db = drizzle({ client: sqlite })
  if (path !== ":memory:") {
    try {
      fs.chmodSync(path, 0o600)
    } catch {}
  }
  return db
}
