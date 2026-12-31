import { Effect } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import fs from "fs/promises"
import path from "path"
import { Auth } from "../../src/auth"

const [provider, value] = process.argv.slice(2)

if (process.env.NOLOSS_READONLY_DATA === "1") {
  await fs.chmod(path.join(process.env.HORDECODE_HOME!, "data"), 0o555)
}

const program = Effect.gen(function* () {
  const auth = yield* Auth.Service
  yield* auth.set(provider, { type: "api", key: value })
}).pipe(
  Effect.provide(LayerNode.compile(Auth.node)),
  Effect.match({
    onFailure: (error) => ({ ok: false, tag: error._tag, message: error.message }),
    onSuccess: () => ({ ok: true }),
  }),
)

console.log(JSON.stringify(await Effect.runPromise(program)))
