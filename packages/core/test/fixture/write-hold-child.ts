import { sql } from "drizzle-orm"
import { Effect } from "effect"

const mode = process.argv[2]
const file = process.argv[3]
const label = process.argv[4]
const ms = Number(process.argv[5])

if (mode === "effect") {
  const { Database } = await import("../../src/database/database")
  const program = Effect.gen(function* () {
    const database = yield* Database.Service
    yield* database.db.transaction(() => Effect.sleep(`${ms} millis`), { label })
  })
  await Effect.runPromise(program.pipe(Effect.provide(Database.layerFromPath(file))))
  console.log(JSON.stringify({ mode, label, ms }))
}

if (mode === "legacy") {
  const { Database } = await import("../../src/storage")
  Database.transaction((db) => {
    db.run(sql`CREATE TABLE IF NOT EXISTS legacy_busy (id text primary key)`)
  })
  const start = Date.now()
  Database.transaction(
    (db) => {
      db.run(sql`INSERT OR REPLACE INTO legacy_busy VALUES ('a')`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    },
    { label },
  )
  console.log(JSON.stringify({ mode, label, ms: Date.now() - start }))
  Database.close()
}
