import { Layer } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Bus } from "@opencode-ai/bus"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { Config } from "@/config/config"
import { NoticeNode } from "@/effect/notice-node"

// Part of shared-nodes.ts, kept apart because the session itself needs them and shared-nodes.ts imports the session.
export const BusNode = LayerNode.make({ service: Bus.Service, layer: Bus.layer, deps: [] })

export const SupervisorRegistryNode = LayerNode.make({
  service: SupervisorRegistryService.Service,
  layer: SupervisorRegistryService.defaultLayer as Layer.Layer<SupervisorRegistryService.Service, never, never>,
  // Config and Notice feed stuck-scan notices.
  deps: [Config.node, NoticeNode],
})
