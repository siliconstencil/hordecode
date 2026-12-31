import { Effect, Layer } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionPrompt as CoreSessionPrompt } from "@opencode-ai/core/session/prompt"
import { Supervisor } from "@opencode-ai/supervisor/spawn"
import { FailureClassifier } from "@opencode-ai/supervisor/failure-classifier"
import { FailureClassifierLive } from "@/session/failure-classifier"
import { PluginV2 } from "@opencode-ai/core/plugin"
import { Session } from "@/session/session"
import { Agent } from "@/agent/agent"
import type { Agent as AgentContract } from "@opencode-ai/agent/agent"
import type { Interface as PermissionContract } from "@opencode-ai/core/permission/index"
import type { Interface as ConfigContract } from "@opencode-ai/core/config/config"
import type { Interface as StorageContract } from "@opencode-ai/core/storage/storage"
import type { Interface as ProviderContract } from "@opencode-ai/core/provider/provider"
import type { Interface as SessionContract } from "@opencode-ai/core/session/session"
import type { Interface as RunStateContract } from "@opencode-ai/core/session/run-state"
import { SessionPrompt } from "@/session/prompt"
import { SessionRunState } from "@/session/run-state"
import { Config } from "@/config/config"
import { Permission } from "@/permission"
import type * as StorageService from "@/storage/storage"
// Notice service for stuck-scan notes.
import { Provider } from "@/provider/provider"
import { Worktree } from "@/worktree"
import { WorkflowRuntime } from "@opencode-ai/workflow/runtime"
import { TrustGate } from "@/project/trust-gate"
import { BusNode, SupervisorRegistryNode, TaskRegistryNode, InboxNode } from "@/effect/shared-nodes"

// The shared packages reach these services through the tags of their contracts, which the app's services share.
// A member that stops fitting fails the typecheck here instead of a subagent at run time.
type Fits<Live extends Contract, Contract> = Live
type MessageMembers = "messages" | "findMessage" | "updateMessage" | "updatePart"
export type ContractsHold = [
  Fits<Agent.Interface, AgentContract.Interface>,
  // Without the members that carry a whole message: the shared packages still type messages with core's own
  // message-v2, which differs from the app's in optional fields.
  Fits<Omit<Session.Interface, MessageMembers>, Omit<SessionContract, MessageMembers>>,
  Fits<SessionRunState.Interface, RunStateContract>,
  Fits<Provider.Interface, ProviderContract>,
  Fits<Config.Interface, ConfigContract>,
  Fits<Permission.Interface, PermissionContract>,
  Fits<StorageService.Interface, StorageContract>,
]

// The child turn runs this package's V1 loop, so its retry oracle is the live one.
export const FailureClassifierNode = LayerNode.make({
  service: FailureClassifier.Service,
  layer: FailureClassifierLive.liveLayer,
  deps: [],
})

// Supervisor imports the core SessionPrompt service, but spawn only calls
// .prompt. The tag split would otherwise change which implementation the app
// runs; provide the mounted opencode copy under the core tag until phase 4
// decides the single loop.
export const CoreSessionPromptNode = LayerNode.make({
  service: CoreSessionPrompt.Service,
  layer: Layer.effect(
    CoreSessionPrompt.Service,
    Effect.gen(function* () {
      const prompt = yield* SessionPrompt.Service
      return prompt as unknown as CoreSessionPrompt.Interface
    }),
  ),
  deps: [SessionPrompt.node],
})

export const SupervisorNode = LayerNode.make({
  service: Supervisor.Service,
  layer: Supervisor.layer as Layer.Layer<Supervisor.Service, never, never>,
  deps: [
    Session.node,
    SupervisorRegistryNode,
    Agent.node,
    SessionPrompt.node,
    CoreSessionPromptNode,
    InboxNode,
    SessionRunState.node,
    PluginV2.node,
    BusNode,
    TaskRegistryNode,
    FailureClassifierNode,
    // Supervisor.layer reads experimental.primary_tools through Config.Service at spawn time.
    Config.node,
  ],
})

// Workflow runtime: wired as an AppLayer peer with explicit deps matching the
// services its layer yields (packages/workflow/src/runtime.ts:290-299). Effect
// Context keys services by tag string, so the opencode-side nodes below satisfy
// the runtime's core-service yields ("@opencode/Provider" etc.) exactly like
// SupervisorNode satisfies Supervisor's core Session.Service. The runtime populates
// workflowRef (runtime.ts:1429), which tool/workflow.ts reads at call time.
// K3: the runtime cannot import the gate (packages/workflow has no opencode
// dependency), so the trust decision is injected here. K5: a child workflow file is
// a code origin, decided by the same mayRunFrom the root lookup uses.
// Upstream 1.19.5 has no workflow runtime and no gate.
export const WorkflowNode = LayerNode.make({
  service: WorkflowRuntime.Service,
  layer: WorkflowRuntime.layer({
    projectScriptGate: (file) => TrustGate.mayRunFrom(file),
  }) as Layer.Layer<WorkflowRuntime.Service, never, never>,
  deps: [
    BusNode,
    InboxNode,
    Worktree.node,
    Provider.node,
    Permission.node,
    Config.node,
    Session.node,
    SupervisorRegistryNode,
  ],
})
