// Child process for database-migration-concurrent.test.ts.
// Mirrors the `horde serve` first start on one fresh DB file: storage/db.ts
// opens and bootstraps the sync client, then the Database service opens its own
// connection and runs DatabaseMigration.apply. All children wait on a file
// barrier so they hit the same fresh file together.
import { Effect } from "effect"
import { Client } from "@opencode-ai/core/storage/db"
import { Database } from "@opencode-ai/core/database/database"

const file = process.argv[2]!
const gate = process.argv[3]!
const ready = process.argv[4]!

await Bun.write(ready, String(process.pid))
while (!(await Bun.file(gate).exists())) await Bun.sleep(2)

const chk = (msg: string) => process.env.MRACE_DEBUG && console.error(`CHK ${process.pid} ${msg}`)
try {
  chk("client:start")
  Client()
  chk("client:done")
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* Database.Service
    }).pipe(Effect.provide(Database.layerFromPath(file))),
  )
  chk("apply:done")
  process.exit(0)
} catch (err) {
  console.error(err instanceof Error ? (err.stack ?? err.message) : String(err))
  process.exit(1)
}
