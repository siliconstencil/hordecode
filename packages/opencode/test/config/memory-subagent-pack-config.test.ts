import { afterEach, expect } from "bun:test"
import path from "path"
import { Effect } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Global } from "@opencode-ai/core/global"
import { Config } from "../../src/config/config"
import { memoryEnforceFlags } from "../../src/session/memory-enforce"
import { provideInstanceEffect, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// memory.subagent_pack set in a config file must reach memoryEnforceFlags (session/prompt.ts reads
// memoryEnforceFlags((yield* config.get()).memory)). The v1 schema once dropped the key.
const it = testEffect(LayerNode.compile(LayerNode.group([Config.node, FSUtil.node, CrossSpawnSpawner.node])))

const configDir = Global.Path.config
afterEach(() => {
  ;(Global.Path as { config: string }).config = configDir
})

const flagsOf = (input: { project?: object; user?: object; trusted: boolean }) =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped({ git: true })
    const user = yield* tmpdirScoped()
    ;(Global.Path as { config: string }).config = user
    if (input.user) yield* FSUtil.use.writeWithDirs(path.join(user, "hordecode.json"), JSON.stringify({ memory: input.user }))
    if (input.project)
      yield* FSUtil.use.writeWithDirs(path.join(dir, "hordecode.json"), JSON.stringify({ memory: input.project }))
    yield* Config.use.invalidate()
    return yield* Config.use.get().pipe(
      Effect.map((config) => memoryEnforceFlags(config.memory, {})),
      provideInstanceEffect(dir, { trust: input.trusted }),
      Effect.provide(testInstanceStoreLayer),
    )
  })

it.live("project hordecode.json memory.subagent_pack: true reaches memoryEnforceFlags", () =>
  Effect.gen(function* () {
    expect((yield* flagsOf({ project: { subagent_pack: true }, trusted: true })).subagentPack).toBe(true)
  }),
)

it.live("global hordecode.json memory.subagent_pack: true reaches memoryEnforceFlags", () =>
  Effect.gen(function* () {
    expect((yield* flagsOf({ user: { subagent_pack: true }, trusted: false })).subagentPack).toBe(true)
  }),
)

it.live("without the key the pack stays off", () =>
  Effect.gen(function* () {
    expect((yield* flagsOf({ trusted: true })).subagentPack).toBe(false)
  }),
)

it.live("pin and remind_once from the project config reach memoryEnforceFlags too", () =>
  Effect.gen(function* () {
    const f = yield* flagsOf({ project: { pin: true, remind_once: true }, trusted: true })
    expect(f.pin).toBe(true)
    expect(f.remind).toBe(true)
  }),
)
