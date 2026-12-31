// The permission contract of the shared packages; the app's service (packages/opencode/src/permission/index.ts)
// registers under the same tag and is the only implementation.
import { Context, type Effect } from "effect"
import type { PermissionV1 } from "../v1/permission"

export type Ruleset = PermissionV1.Ruleset
export type AskInput = PermissionV1.AskInput

export interface Interface {
  readonly ask: (input: AskInput, abortSignal?: AbortSignal) => Effect.Effect<void, PermissionV1.Error>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Permission") {}
