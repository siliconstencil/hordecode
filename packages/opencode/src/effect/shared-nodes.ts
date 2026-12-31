import { Layer } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2 } from "@opencode-ai/core/event"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Goal } from "@opencode-ai/core/session/goal"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { Inbox } from "@opencode-ai/inbox"
import { Memory } from "@opencode-ai/memory"
import { node as EmbeddingNode } from "@opencode-ai/memory/embedding/service"
import { node as VectorStoreNode } from "@opencode-ai/memory/embedding/vector-store"
import { SupervisorWaiter } from "@opencode-ai/supervisor/waiter"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { Config } from "@/config/config"
import { BusNode, SupervisorRegistryNode } from "@/effect/registry-nodes"
import { Provider } from "@/provider/provider"
import { Session } from "@/session/session"
import { Storage } from "@/storage/storage"

/**
 * The one definition of each service that the prompt loop, the tools and the supervisor share.
 *
 * Hordecode-own: each of them had its own copy of these nodes, and the builder makes one instance per node
 * object. The app ran three checkpoint services, each with its own list of running writers, and Inbox, the waiter and
 * Goal ran on core's second Session and Storage. test/effect/one-instance.test.ts keeps it at one.
 *
 * Do not import the prompt loop or the tool registry here: both import this file.
 */
export { BusNode, SupervisorRegistryNode }

export const TaskRegistryNode = LayerNode.make({
  service: TaskRegistry.Service,
  layer: TaskRegistry.layer as Layer.Layer<TaskRegistry.Service>,
  deps: [Database.node, BusNode, Config.node],
})

export const MemoryNode = LayerNode.make({
  service: Memory.Service,
  layer: Memory.layer as Layer.Layer<Memory.Service>,
  // Memory lock deps
  deps: [Database.node, Config.node, EmbeddingNode, VectorStoreNode, FSUtil.node, EffectFlock.node],
})

export const InboxNode = LayerNode.make({
  service: Inbox.Service,
  layer: Inbox.layer as unknown as Layer.Layer<Inbox.Service, never, never>,
  deps: [Database.node, BusNode, SupervisorRegistryNode, Session.node],
})

export const SupervisorWaiterNode = LayerNode.make({
  service: SupervisorWaiter.Service,
  layer: SupervisorWaiter.layer as unknown as Layer.Layer<SupervisorWaiter.Service, never, never>,
  deps: [Database.node, BusNode, SupervisorRegistryNode, Session.node],
})

export const GoalNode = LayerNode.make({
  service: Goal.Service,
  layer: Goal.layer as unknown as Layer.Layer<Goal.Service, never, never>,
  deps: [BusNode, Storage.node],
})

export const SessionCheckpointNode = LayerNode.make({
  service: SessionCheckpoint.Service,
  layer: SessionCheckpoint.layer as Layer.Layer<SessionCheckpoint.Service, never, never>,
  deps: [
    Session.node,
    BusNode,
    EventV2.node,
    Config.node,
    MemoryNode,
    TaskRegistryNode,
    SupervisorRegistryNode,
    Provider.node,
  ],
})

export const SessionPruneNode = LayerNode.make({
  service: SessionPrune.Service,
  layer: SessionPrune.layer as Layer.Layer<SessionPrune.Service, never, never>,
  deps: [Session.node, Config.node, SessionCheckpointNode, SupervisorRegistryNode],
})
