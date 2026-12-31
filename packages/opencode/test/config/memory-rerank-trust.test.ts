import { afterEach, expect } from "bun:test"
import path from "path"
import { Effect } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { Config } from "../../src/config/config"
import * as TrustGate from "../../src/project/trust-gate"
import { provideInstanceEffect, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// memory.embedding and memory.rerank each start a model download and memory.cc_index indexes the user's Claude Code
// memory, so an untrusted repository must not turn them on
// (FORK-RULES 5.1).
const it = testEffect(LayerNode.compile(LayerNode.group([Config.node, FSUtil.node, CrossSpawnSpawner.node])))

const configDir = Global.Path.config
afterEach(() => {
  ;(Global.Path as { config: string }).config = configDir
  TrustGate._setWarnSink()
})

const memoryOf = (input: { file: string; project: object; trusted: boolean; user?: object }) =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped({ git: true })
    const user = yield* tmpdirScoped()
    ;(Global.Path as { config: string }).config = user
    if (input.user) yield* FSUtil.use.writeWithDirs(path.join(user, "hordecode.json"), JSON.stringify({ memory: input.user }))
    yield* FSUtil.use.writeWithDirs(path.join(dir, input.file), JSON.stringify({ memory: input.project }))
    yield* Config.use.invalidate()
    return yield* Config.use.get().pipe(
      Effect.map((config) => ({
        embedding: config.memory?.embedding,
        rerank: config.memory?.rerank,
        cc_index: config.memory?.cc_index,
      })),
      provideInstanceEffect(dir, { trust: input.trusted }),
      Effect.provide(testInstanceStoreLayer),
    )
  })

const both = { embedding: true, rerank: true, cc_index: true }
const none = { embedding: undefined, rerank: undefined, cc_index: undefined }

for (const file of ["hordecode.json", ".hordecode/hordecode.json", "opencode.json", ".opencode/opencode.json"]) {
  it.live(`${file}: model keys of an untrusted project are ignored`, () =>
    Effect.gen(function* () {
      expect(yield* memoryOf({ file, project: both, trusted: false })).toEqual(none)
    }),
  )
  it.live(`${file}: model keys of a trusted project apply`, () =>
    Effect.gen(function* () {
      expect(yield* memoryOf({ file, project: both, trusted: true })).toEqual(both)
    }),
  )
}

it.live("an untrusted project does not undo the user's own model keys", () =>
  Effect.gen(function* () {
    const got = yield* memoryOf({ file: "hordecode.json", project: both, user: both, trusted: false })
    expect(got).toEqual(both)
  }),
)

it.live("an untrusted project may still turn a model off", () =>
  Effect.gen(function* () {
    const off = { embedding: false, rerank: false, cc_index: false }
    expect(yield* memoryOf({ file: "hordecode.json", project: off, user: both, trusted: false })).toEqual(off)
  }),
)

it.live("the ignored keys are named in one warning", () =>
  Effect.gen(function* () {
    const messages: string[] = []
    TrustGate._setWarnSink((message) => messages.push(message))
    yield* memoryOf({ file: "hordecode.json", project: both, trusted: false })
    const hits = messages.filter((m) => m.includes("memory.embedding"))
    expect(hits).toHaveLength(1)
    expect(hits[0]).toContain("memory.rerank")
    expect(hits[0]).toContain("memory.cc_index")
  }),
)
