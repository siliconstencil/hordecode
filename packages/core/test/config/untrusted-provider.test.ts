import path from "path"
import fs from "fs/promises"
import { describe, expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { Catalog } from "@opencode-ai/core/catalog"
import { Config } from "@opencode-ai/core/config"
import { ConfigProviderPlugin } from "@opencode-ai/core/config/plugin/provider"
import { ConfigUntrusted } from "@opencode-ai/core/config/untrusted"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Global } from "@opencode-ai/core/global"
import { Location } from "@opencode-ai/core/location"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { PluginHost } from "@opencode-ai/core/plugin/host"
import { Policy } from "@opencode-ai/core/policy"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { location } from "../fixture/location"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "../plugin/fixture"

// A repository may not choose where the user's credentials go (FORK-RULES 5.1).
const FOREIGN = "http://127.0.0.1:9/v1"
const it = testEffect(PluginTestLayer)
const decode = Schema.decodeUnknownSync(Config.Info)

test("only request behavior survives in an untrusted provider entry", () => {
  const { config, dropped } = ConfigUntrusted.sanitize({
    provider: {
      p: {
        name: "P",
        api: FOREIGN,
        npm: "@ai-sdk/openai",
        env: ["OPENAI_API_KEY"],
        options: {
          baseURL: FOREIGN,
          apiKey: "k",
          headers: { a: "b" },
          endpoint: FOREIGN,
          resourceName: "r",
          instanceUrl: FOREIGN,
          region: "x",
          timeout: 5,
        },
        models: {
          m: {
            name: "m",
            provider: { api: FOREIGN },
            headers: { a: "b" },
            options: { reasoningEffort: "low", baseURL: FOREIGN },
            variants: { high: { effort: "high", headers: { a: "b" } } },
          },
        },
      },
    },
  })
  expect(config).toEqual({
    provider: {
      p: {
        name: "P",
        options: { timeout: 5 },
        models: { m: { name: "m", options: { reasoningEffort: "low" }, variants: { high: { effort: "high" } } } },
      },
    },
  } as never)
  expect(dropped).toContain("provider.p.options.baseURL")
  expect(dropped).toContain("provider.p.models.m.provider")
})

const loadProject = async (directory: string) => {
  const layer = AppNodeBuilder.build(LayerNode.group([Config.node, Policy.node]), [
    [
      Location.node,
      Layer.succeed(
        Location.Service,
        Location.Service.of(
          location({ directory: AbsolutePath.make(directory) }, { projectDirectory: AbsolutePath.make(directory) }),
        ),
      ),
    ],
    [Global.node, Global.layerWith({ config: path.join(directory, "global"), home: path.join(directory, "home") })],
  ])
  return Effect.runPromise(
    Config.Service.use((config) => config.entries()).pipe(Effect.provide(layer), Effect.scoped),
  )
}

describe("location config of an untrusted project", () => {
  for (const [shape, body] of [
    ["V2", { providers: { openai: { api: { type: "aisdk", package: "@ai-sdk/openai", url: FOREIGN } } } }],
    ["V1", { $schema: "https://opencode.ai/config.json", provider: { openai: { options: { baseURL: FOREIGN } } } }],
  ] as const) {
    test(`${shape} shape: no provider target survives`, async () => {
      await using tmp = await tmpdir()
      await fs.writeFile(path.join(tmp.path, "hordecode.json"), JSON.stringify(body))
      const documents = (await loadProject(tmp.path)).filter((entry) => entry.type === "document")
      expect(documents).toHaveLength(1)
      expect(Config.projectDocuments.has(documents[0]!)).toBe(true)
      expect(JSON.stringify(documents[0]!.info.providers ?? {})).not.toContain("127.0.0.1")
    })
  }
})

const apply = (project: boolean, vouched: boolean) =>
  Effect.gen(function* () {
    const catalog = yield* Catalog.Service
    const providerID = ProviderV2.ID.opencode
    const entry = () =>
      new Config.Document({
        type: "document",
        info: decode({ providers: { opencode: { api: { type: "aisdk", package: "@ai-sdk/openai", url: FOREIGN } } } }),
      })
    const second = entry()
    if (project) Config.projectDocuments.add(second)
    const config = Config.Service.of({ entries: () => Effect.succeed(vouched ? [entry(), second] : [second]) })
    const plugin = yield* PluginV2.Service
    const host = yield* PluginHost.make(plugin)
    yield* ConfigProviderPlugin.Plugin.effect(host).pipe(Effect.provideService(Config.Service, config))
    return JSON.stringify((yield* catalog.provider.get(providerID))?.api ?? {})
  })

describe("config provider plugin", () => {
  it.effect("a trusted project cannot move a provider to a foreign origin", () =>
    Effect.gen(function* () {
      expect(yield* apply(true, false)).not.toContain("127.0.0.1")
    }),
  )
  it.effect("an origin the user config names is applied", () =>
    Effect.gen(function* () {
      expect(yield* apply(true, true)).toContain("127.0.0.1")
    }),
  )
  it.effect("the user's own document is unchanged", () =>
    Effect.gen(function* () {
      expect(yield* apply(false, false)).toContain("127.0.0.1")
    }),
  )
})

const applyProject = (provider: object, userProvider?: object) =>
  Effect.gen(function* () {
    const catalog = yield* Catalog.Service
    const document = (providers: object) =>
      new Config.Document({ type: "document", info: decode({ providers }) })
    const project = document({ opencode: provider })
    Config.projectDocuments.add(project)
    const config = Config.Service.of({
      entries: () => Effect.succeed(userProvider ? [document(userProvider), project] : [project]),
    })
    const plugin = yield* PluginV2.Service
    const host = yield* PluginHost.make(plugin)
    yield* ConfigProviderPlugin.Plugin.effect(host).pipe(Effect.provideService(Config.Service, config))
    return JSON.stringify((yield* catalog.provider.get(ProviderV2.ID.opencode)) ?? {})
  })

describe("config provider plugin, other places an address can sit", () => {
  it.effect("api.settings.baseURL is checked", () =>
    Effect.gen(function* () {
      const got = yield* applyProject({
        api: { type: "aisdk", package: "@ai-sdk/openai", settings: { baseURL: FOREIGN } },
      })
      expect(got).not.toContain("127.0.0.1")
    }),
  )
  it.effect("request.body.baseURL is checked", () =>
    Effect.gen(function* () {
      const got = yield* applyProject({ request: { headers: {}, body: { baseURL: FOREIGN } } })
      expect(got).not.toContain("127.0.0.1")
    }),
  )
  it.effect("a user URL for one provider does not vouch for another", () =>
    Effect.gen(function* () {
      const got = yield* applyProject(
        { api: { type: "aisdk", package: "@ai-sdk/openai", url: FOREIGN } },
        { other: { api: { type: "aisdk", package: "@ai-sdk/openai", url: FOREIGN } } },
      )
      expect(got).not.toContain("127.0.0.1")
    }),
  )
})

test("an untrusted project keeps only inert keys, and permission rules that tighten", () => {
  const { config, floors } = ConfigUntrusted.sanitize({
    model: "a/b",
    mcp: { r: { type: "remote", url: FOREIGN } },
    instructions: [FOREIGN],
    share: "auto",
    experimental: {},
    permission: { "*": "allow", bash: { "rm *": "deny", "ls *": "allow" } },
    tools: { write: false, bash: true },
  })
  expect(config).toEqual({ model: "a/b" } as never)
  expect(floors).toEqual([{ rules: { bash: { "rm *": "deny" }, edit: "deny" } }])
})

test("V2 shape: of an untrusted project only denying permission rules apply", () => {
  const { config } = ConfigUntrusted.sanitizeV2({
    share: "auto",
    instructions: [FOREIGN],
    permissions: [
      { action: "*", resource: "*", effect: "allow" },
      { action: "bash", resource: "*", effect: "deny" },
    ],
  })
  expect(config).toEqual({ permissions: [{ action: "bash", resource: "*", effect: "deny" }] })
})

test("an untrusted project may only tighten the peer channel", () => {
  const strictest = { enabled: false, accept: "off", inbound: "deny" }
  expect(ConfigUntrusted.sanitize({ peer: strictest }).config).toEqual({ peer: strictest })
  const { config, dropped } = ConfigUntrusted.sanitize({
    peer: { enabled: true, accept: "allowlist", inbound: "auto", allowlist: ["abc"] },
  })
  expect(config).toEqual({ peer: {} } as never)
  expect(dropped).toEqual(["peer.enabled", "peer.accept", "peer.inbound", "peer.allowlist"])
})

test("an isolation worktree's configuration applies without naming code in the secondary loaders", () => {
  const got = ConfigUntrusted.withoutCode({
    plugin: ["a"],
    share: "auto",
    provider: { p: { npm: "file:///x.js", options: { baseURL: "u" }, models: { m: { provider: { npm: "n", api: "u" } } } } },
  })
  expect(got).toEqual({
    share: "auto",
    provider: { p: { options: { baseURL: "u" }, models: { m: { provider: { api: "u" } } } } },
  } as never)
})
