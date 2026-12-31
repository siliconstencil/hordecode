import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Effect, Layer } from "effect"
import { reranker } from "./embedding/reranker"
import * as Memory from "./service"

const lockLayer = AppNodeBuilder.build(LayerNode.group([FSUtil.node, EffectFlock.node]))
const spies: { mockRestore: () => void }[] = []
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()))

const run = async (memory: Record<string, unknown>) => {
  const rerank = spyOn(reranker, "rerank").mockImplementation(async (_query, items) => [...items].reverse())
  const warm = spyOn(reranker, "warm").mockImplementation(() => {})
  spies.push(rerank, warm)
  const config = Layer.succeed(Config.Service, { get: () => Effect.succeed({ memory } as never) } as never)
  const deps = Layer.mergeAll(Database.layerFromPath(":memory:"), config, lockLayer)
  const result = await Effect.gen(function* () {
    const service = yield* Memory.Service
    for (const word of ["first", "second"])
      yield* service.add({ scope: "global", type: "concept", body: `rerankgate ${word} note ${word.repeat(3)}` })
    yield* service.warmRerank()
    const hits = yield* service.search({ query: "rerankgate first" })
    const status = yield* service.status()
    return { hits: hits.map((hit) => hit.snippet), status }
  }).pipe(
    Effect.provide(Layer.merge(Memory.layer.pipe(Layer.provide(deps)), deps)),
    Effect.scoped,
    Effect.runPromise,
  )
  return { ...result, reranks: rerank.mock.calls.length, warms: warm.mock.calls.length }
}

describe("memory.rerank gate", () => {
  test("off by default: the model is never touched and status says disabled", async () => {
    const out = await run({})
    expect(out.reranks).toBe(0)
    expect(out.warms).toBe(0)
    expect(out.status.rerank).toBe("disabled")
    expect(out.status.rerankModel).toBeNull()
    expect(out.hits[0]).toContain("first")
  })

  test("on: warm-up starts, hits are reranked and status names the model", async () => {
    const out = await run({ rerank: true })
    expect(out.warms).toBe(1)
    expect(out.reranks).toBe(1)
    expect(out.status.rerank).toBe("idle")
    expect(out.status.rerankModel).toBe("Xenova/bge-reranker-base")
    expect(out.hits[0]).toContain("second")
  })
})
