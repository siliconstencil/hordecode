// W0B: writes one file through FSUtil.writeWithDirs so a test can observe what
// a rejected write leaves on disk. Prints FAILED and exits 0 when the write is
// refused, WROTE when it succeeds.
import { Effect } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { LayerNodePlatform } from "@opencode-ai/core/effect/app-node-platform"
import { FSUtil } from "@opencode-ai/core/fs-util"

const [target] = process.argv.slice(2)
const live = LayerNode.compile(LayerNode.group([FSUtil.node, LayerNodePlatform.filesystem]))

Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    yield* fs.writeWithDirs(target, "new content")
  }).pipe(Effect.provide(live)),
)
  .then(() => console.log("WROTE"))
  .catch((error) => {
    console.log("FAILED", error instanceof Error ? error.message : String(error))
  })
