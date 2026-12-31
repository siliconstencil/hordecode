import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import * as MemoryModule from "./service"
import { SHORT_BODY_CHARS } from "./service"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"

const lockLayer = AppNodeBuilder.build(LayerNode.group([FSUtil.node, EffectFlock.node]))
const configLayer = Layer.succeed(Config.Service, {
  get: () => Effect.succeed({ memory: {} } as never),
  getGlobal: () => Effect.succeed({} as never),
  getConsoleState: () => Effect.succeed({ consoleManagedProviders: [], activeOrgName: undefined, switchableOrgCount: 0 } as never),
  update: () => Effect.succeed(undefined as never),
  updateGlobal: () => Effect.succeed({} as never),
  invalidate: () => Effect.succeed(undefined as never),
  directories: () => Effect.succeed([] as never),
  waitForDependencies: () => Effect.succeed(undefined as never),
} as never)

async function run(bodies: Record<string, string>) {
  const deps = Layer.mergeAll(Database.layerFromPath(":memory:"), configLayer, lockLayer)
  const all = Layer.merge(MemoryModule.layer.pipe(Layer.provide(deps)), deps)
  return Effect.gen(function* () {
    const mem = yield* MemoryModule.Service
    const add = (mem as unknown as { add: (i: unknown) => Effect.Effect<{ id: number }> }).add
    for (const body of Object.values(bodies)) yield* add({ scope: "global", type: "decision", body })
    return yield* mem.search({ query: "zqxjshort" })
  }).pipe(Effect.provide(all), Effect.scoped, Effect.runPromise)
}

describe("memory search body size", () => {
  test("a short hit returns its whole body, not an FTS snippet", async () => {
    const filler = Array.from({ length: 60 }, (_, i) => `line${i} detail`).join(" ")
    const body = `zqxjshort first ${filler} LAST-SENTENCE-MARKER`
    expect(body.length).toBeLessThanOrEqual(SHORT_BODY_CHARS)
    const hits = await run({ a: body })
    expect(hits[0]?.snippet).toBe(body)
  })

  test("a long hit stays a truncated excerpt", async () => {
    const body = `zqxjshort ${"padding word ".repeat(400)} TAIL-MARKER`
    expect(body.length).toBeGreaterThan(SHORT_BODY_CHARS)
    const hits = await run({ a: body })
    expect(hits[0]?.snippet.length).toBeLessThan(body.length)
    expect(hits[0]?.snippet).not.toContain("TAIL-MARKER")
  })
})
