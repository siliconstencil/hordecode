import { Effect, Fiber } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { Database as Storage } from "@opencode-ai/core/storage"
import { Path } from "@opencode-ai/core/storage/db"
import { waitIdle } from "@opencode-ai/core/database/writer-gate"

const program = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db.run("CREATE TABLE IF NOT EXISTS dbx_probe (id text)")
  Storage.Client()

  const a = yield* Effect.forkChild(
    Effect.exit(
      db.transaction(() =>
        Effect.gen(function* () {
          yield* db.run("INSERT INTO dbx_probe VALUES ('tx-a')")
          yield* Effect.sleep("300 millis")
          return yield* Effect.fail(new Error("tx-a fails"))
        }),
      ),
    ),
  )
  yield* Effect.sleep("100 millis")
  yield* waitIdle("probe")
  Storage.use((d) => d.run("INSERT INTO dbx_probe VALUES ('legacy-a')"))
  yield* Fiber.join(a)
  const rowsA = Storage.use((d) => d.all("SELECT id FROM dbx_probe"))

  const b = yield* Effect.forkChild(
    Effect.exit(
      db.transaction(() =>
        Effect.gen(function* () {
          yield* db.run("INSERT INTO dbx_probe VALUES ('tx-b')")
          yield* Effect.sleep("300 millis")
        }),
      ),
    ),
  )
  yield* Effect.sleep("100 millis")
  yield* waitIdle("probe")
  let legacyTx = "ok"
  try {
    Storage.transaction((tx: any) => tx.run("INSERT INTO dbx_probe VALUES ('legacy-b')"))
  } catch (e: any) {
    legacyTx = "error: " + String(e?.message ?? e).slice(0, 160)
  }
  const exitB = yield* Fiber.join(b)
  const rowsB = Storage.use((d) => d.all("SELECT id FROM dbx_probe"))

  const c = yield* Effect.forkChild(
    db.transaction(() =>
      Effect.gen(function* () {
        yield* db.run("INSERT INTO dbx_probe VALUES ('tx-c')")
        yield* Effect.sleep("300 millis")
      }),
    ),
  )
  yield* Effect.sleep("100 millis")
  const start = performance.now()
  yield* waitIdle("probe")
  Storage.use((d) => d.run("INSERT INTO dbx_probe VALUES ('gated-c')"))
  const gatedElapsed = performance.now() - start
  yield* Fiber.join(c)

  console.log(
    JSON.stringify({
      rowsA: rowsA.map((row: any) => row.id),
      legacyTx,
      effectTxB: exitB._tag,
      rowsB: rowsB.map((row: any) => row.id),
      gatedElapsed,
    }),
  )
})

Effect.runPromise(program.pipe(Effect.provide(Database.layerFromPath(Path)))).catch((error) => {
  console.error(error)
  process.exit(1)
})
