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
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"

const file = process.argv[2]!
const gate = process.argv[3]!
const gate2 = process.argv[4]!
const ready = process.argv[5]!
const dbReady = process.argv[6]!

const config = Layer.succeed(
  Config.Service,
  Config.Service.of({
    get: () => Effect.die("unused"),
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
      const lockDeps = AppNodeBuilder.build(LayerNode.group([FSUtil.node, EffectFlock.node]))
      const memory = Memory.layer.pipe(Layer.provide(config), Layer.provide(Layer.succeed(Database.Service, db)), Layer.provide(lockDeps))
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
