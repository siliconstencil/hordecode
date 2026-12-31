import { sql } from "drizzle-orm"

const { Database } = await import("../../src/storage")
const write = (id: string) => (db: { run: (query: ReturnType<typeof sql>) => unknown }) => {
  db.run(sql`INSERT OR REPLACE INTO legacy_busy VALUES (${id})`)
}
// The async write meets the held lock first and waits; the plain write arrives while it waits.
const waiting = Database.transactionAsync(write("async") as never, { label: "legacy-busy-plain" })
await Bun.write(process.argv[2]!, "waiting")
const start = Date.now()
let plain = "ok"
try {
  Database.use(write("plain") as never)
} catch (error) {
  plain = String(error)
}
const ms = Date.now() - start
await waiting
const after = (Database.Client().$client.query("PRAGMA busy_timeout").get() as { timeout?: number } | null)?.timeout ?? -1
console.log(JSON.stringify({ plain, ms, after }))
Database.close()
