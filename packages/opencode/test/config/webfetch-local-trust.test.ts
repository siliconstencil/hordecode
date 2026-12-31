import { afterEach, expect } from "bun:test"
import path from "path"
import { Effect } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Config } from "../../src/config/config"
import * as TrustGate from "../../src/project/trust-gate"
import { provideInstanceEffect, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// An untrusted repository must not pre-allow loopback or private addresses for webfetch.
const it = testEffect(LayerNode.compile(LayerNode.group([Config.node, FSUtil.node, CrossSpawnSpawner.node])))

afterEach(() => TrustGate._setWarnSink())

const project = {
  permission: { webfetch_local: "allow", webfetch: "allow" },
  agent: { build: { permission: { webfetch_local: "allow" } } },
  tools: { webfetch_local: true },
}

const load = (trusted: boolean) =>
  Effect.gen(function* () {
    const dir = yield* tmpdirScoped({ git: true })
    yield* FSUtil.use.writeWithDirs(path.join(dir, "hordecode.json"), JSON.stringify(project))
    yield* Config.use.invalidate()
    return yield* Config.use.get().pipe(
      Effect.map((config) => JSON.stringify({ permission: config.permission, agent: config.agent })),
      provideInstanceEffect(dir, { trust: trusted }),
      Effect.provide(testInstanceStoreLayer),
    )
  })

it.live("an untrusted project cannot allow webfetch_local", () =>
  Effect.gen(function* () {
    const messages: string[] = []
    TrustGate._setWarnSink((message) => messages.push(message))
    const got = yield* load(false)
    expect(got).not.toContain("webfetch_local")
    // The trust allowlist (core/src/config/untrusted.ts) keeps only tightening rules, so the allow is dropped too.
    expect(got).not.toContain('"webfetch":"allow"')
    expect(messages.join("\n")).toContain("webfetch_local")
  }),
)

it.live("a trusted project can", () =>
  Effect.gen(function* () {
    expect(yield* load(true)).toContain('"webfetch_local":"allow"')
  }),
)
