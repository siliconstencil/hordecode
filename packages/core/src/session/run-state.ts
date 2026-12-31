// The run-state contract of the shared packages; the app's service (packages/opencode/src/session/run-state.ts)
// registers under the same tag and is the only implementation.
import { Context, type Effect } from "effect"
import type { SessionID } from "./schema"

export interface Interface {
  readonly cancelSupervisor: (sessionID: SessionID, agentID: string) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/SessionRunState") {}

export * as SessionRunState from "./run-state"
