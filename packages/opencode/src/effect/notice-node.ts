// Notice service node shared by opencode layer nodes.
import { Bus } from "@opencode-ai/bus"
import { Notice } from "@opencode-ai/core/notice"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"

export const NoticeBusNode = LayerNode.make({
  service: Bus.Service,
  layer: Bus.layer,
  deps: [],
})

export const NoticeNode = LayerNode.make({
  service: Notice.Service,
  layer: Notice.layer,
  deps: [NoticeBusNode],
})
