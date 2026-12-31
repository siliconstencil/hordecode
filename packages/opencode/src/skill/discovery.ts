import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, Layer, Context } from "effect"
import { SkillDiscovery } from "@opencode-ai/core/skill/discovery"

export interface Interface {
  readonly pull: (url: string) => Effect.Effect<string[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SkillDiscovery") {}

// Hordecode: thin wrapper over the core discovery service so the index-keyed
// cache and path guards live in one implementation.
const layer: Layer.Layer<Service, never, SkillDiscovery.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const discovery = yield* SkillDiscovery.Service
    return Service.of({
      pull: (url) => discovery.pull(url),
    })
  }),
)

export const node = LayerNode.make({ service: Service, layer, deps: [SkillDiscovery.node] })

export * as Discovery from "./discovery"
