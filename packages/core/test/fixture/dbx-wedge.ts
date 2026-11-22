import { Effect, Fiber } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { Database as Storage } from "@opencode-ai/core/storage"
import { Path } from "@opencode-ai/core/storage/db"

const program = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db.run("CREATE TABLE IF NOT EXISTS dbx_probe (id text)")
  Storage.Client()
  const fiber = yield* Effect.forkChild(
    db.transaction(() =>
      Effect.gen(function* () {
        yield* db.run("INSERT INTO dbx_probe VALUES ('tx')")
        yield* Effect.sleep("300 millis")
      }),
    ),
  )
  yield* Effect.sleep("100 millis")
  const start = performance.now()
  Storage.use((d) => d.run("INSERT INTO dbx_probe VALUES ('legacy')"))
  const elapsed = performance.now() - start
  yield* Fiber.join(fiber)
  console.log(JSON.stringify({ elapsed }))
})

Effect.runPromise(program.pipe(Effect.provide(Database.layerFromPath(Path)))).catch((error) => {
  console.error(error)
  process.exit(1)
})
