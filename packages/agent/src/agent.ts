// What the shared packages need to know about an agent. The app's agent service
// (packages/opencode/src/agent/agent.ts) registers under the same tag and is the only implementation;
// packages/opencode/src/effect/supervisor-node.ts proves at compile time that it fits this contract.
import { Context, type Effect } from "effect"

export interface Info {
  readonly name: string
  readonly mode: "subagent" | "primary" | "all"
  readonly permission: readonly { readonly permission: string; readonly pattern: string; readonly action: string }[]
  readonly prompt?: string | undefined
  readonly completionGate?: boolean | undefined
  /** Namespace of the skill pipeline this agent loads: "harness" or "research". */
  readonly skillPipeline?: string | undefined
}

export interface Interface {
  /** Undefined for a name no agent has. */
  readonly get: (agent: string) => Effect.Effect<Info | undefined>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Agent") {}

export * as Agent from "./agent"
