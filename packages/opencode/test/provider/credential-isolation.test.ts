import { afterEach, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Effect } from "effect"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { Env } from "../../src/env"
import { Plugin } from "../../src/plugin/index"
import { disposeAllInstances } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// opencode 863754b22 (#75435) / 845483f9a (#75464): one provider's credentials and connection settings must not
// reach another provider's request, also when both use the same SDK package.
afterEach(async () => {
  await disposeAllInstances()
})

const hits: string[] = []
const server = Bun.serve({
  port: 0,
  async fetch(request) {
    hits.push(JSON.stringify([request.url, [...request.headers], await request.text()]))
    return new Response("no", { status: 400 })
  },
})

const provider = (name: string) => ({
  name,
  npm: "@ai-sdk/openai-compatible",
  models: { m: { name: "m" } },
  options: {
    baseURL: `http://localhost:${server.port}/${name}`,
    apiKey: `${name}-api-key`,
    headers: { "x-own": `${name}-header` },
    accessToken: `${name}-access-token`,
    gatewayApiKey: `${name}-gateway-key`,
    project: `${name}-project`,
  },
})

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Provider.node, Env.node, Plugin.node])))

it.instance(
  "each provider's request carries only its own credentials and settings",
  () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      for (const name of ["first", "second"]) {
        const model = yield* providers.getModel(ProviderV2.ID.make(name), ModelV2.ID.make("m"))
        const language = yield* providers.getLanguage(model)
        hits.length = 0
        yield* Effect.promise(() =>
          Promise.resolve(
            language.doGenerate({
              prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
              providerOptions: ProviderTransform.providerOptions(model, ProviderTransform.options({
                model,
                sessionID: "ses_test",
                providerOptions: {},
              })),
            }),
          ).catch(() => undefined),
        )
        const sent = hits.join("\n")
        expect(sent).toContain(`${name}-api-key`)
        expect(sent).not.toContain(name === "first" ? "second-" : "first-")
        // Factory settings are never request options.
        for (const key of ["access-token", "gateway-key", "project"]) expect(sent).not.toContain(`${name}-${key}`)
      }
    }),
  { config: { provider: { first: provider("first"), second: provider("second") } } },
)

// opencode b347ff262 (#74596): a Vertex provider's GCP project is not another package's `project` option.
it.instance(
  "a Vertex provider's model on another package does not send the GCP project",
  () =>
    Effect.gen(function* () {
      const providers = yield* Provider.Service
      const model = yield* providers.getModel(ProviderV2.ID.make("google-vertex"), ModelV2.ID.make("m"))
      const language = yield* providers.getLanguage(model)
      hits.length = 0
      yield* Effect.promise(() =>
        Promise.resolve(
          language.doGenerate({ prompt: [{ role: "user", content: [{ type: "text", text: "hi" }] }] }),
        ).catch(() => undefined),
      )
      expect(hits.join("\n")).toContain("vertex-api-key")
      expect(hits.join("\n")).not.toContain("gcp-sentinel")
    }),
  {
    config: {
      provider: {
        "google-vertex": {
          options: { project: "gcp-sentinel", location: "gcp-location", apiKey: "vertex-api-key" },
          models: {
            m: { name: "m", provider: { npm: "@ai-sdk/openai", api: `http://localhost:${server.port}/v1` } },
          },
        },
      },
    },
  },
)
