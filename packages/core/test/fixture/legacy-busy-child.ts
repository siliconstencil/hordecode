import { sql } from "drizzle-orm"

const { Database } = await import("../../src/storage")
const start = Date.now()
Database.transaction((db) => {
  db.run(sql`INSERT OR REPLACE INTO legacy_busy VALUES ('a')`)
})
console.log(JSON.stringify({ ms: Date.now() - start }))
Database.close()
