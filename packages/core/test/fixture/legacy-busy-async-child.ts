import { sql } from "drizzle-orm"

const { Database } = await import("../../src/storage")
const marker = process.argv[2]
const start = Date.now()
const done = Database.transactionAsync(
  (db) => {
    db.run(sql`INSERT OR REPLACE INTO legacy_busy VALUES ('a')`)
  },
  { label: "legacy-busy-async" },
)
const during =
  (Database.Client().$client.query("PRAGMA busy_timeout").get() as { timeout?: number } | null)?.timeout ?? -1
await Bun.write(marker, "read")
const result = await done.then(
  () => "ok",
  (error) => `error:${String(error)}`,
)
const after =
  (Database.Client().$client.query("PRAGMA busy_timeout").get() as { timeout?: number } | null)?.timeout ?? -1
console.log(JSON.stringify({ during, after, result, ms: Date.now() - start }))
Database.close()
