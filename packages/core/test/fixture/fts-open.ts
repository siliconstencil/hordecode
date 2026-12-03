// Child process for memory-fts-concurrent.test.ts.
// Mirrors `horde serve` on a fresh DB: storage/db.ts bootstraps the sync
// client, the Database service runs migrations, then the Memory layer runs its
// FTS init (triggers + rebuild). Two file barriers align the children so their
// FTS init sections start together, the interleaving the fix has to survive.
import { Effect, Layer } from "effect"
import { Client } from "@opencode-ai/core/storage/db"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { Memory } from "@opencode-ai/memory"

const file = process.argv[2]!
const gate = process.argv[3]!
const gate2 = process.argv[4]!
const ready = process.argv[5]!
const dbReady = process.argv[6]!

const config = Layer.succeed(
  Config.Service,
  Config.Service.of({
    get: () => Effect.die("unused"),
    getGlobal: () => Effect.die("unused"),
    getConsoleState: () => Effect.die("unused"),
    update: () => Effect.die("unused"),
    updateGlobal: () => Effect.die("unused"),
    invalidate: () => Effect.die("unused"),
    directories: () => Effect.die("unused"),
    waitForDependencies: () => Effect.die("unused"),
  }),
)

const waitFile = async (path: string) => {
  while (!(await Bun.file(path).exists())) await Bun.sleep(2)
}

await Bun.write(ready, String(process.pid))
await waitFile(gate)

try {
  Client()
  await Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* Database.Service
      yield* Effect.promise(() => Bun.write(dbReady, String(process.pid)))
      yield* Effect.promise(() => waitFile(gate2))
      const memory = Memory.layer.pipe(Layer.provide(config), Layer.provide(Layer.succeed(Database.Service, db)))
      yield* Effect.gen(function* () {
        yield* Memory.Service
      }).pipe(Effect.provide(memory))
    }).pipe(Effect.provide(Database.layerFromPath(file))),
  )
  process.exit(0)
} catch (err) {
  const raw = err as { message?: string; stack?: string; cause?: unknown }
  console.error(String(raw?.message ?? raw), raw?.cause ? `\nCAUSE ${String(raw.cause)}` : "", "\n", raw?.stack ?? "")
  process.exit(1)
}
