// The config contract of the shared packages; the app's service (packages/opencode/src/config/config.ts) registers
// under the same tag and is the only implementation. Both use the one schema, ConfigV1.
import { Context, type Effect } from "effect"
import type { ConfigV1 } from "../v1/config/config"

export type Info = ConfigV1.Info

export interface Interface {
  readonly get: () => Effect.Effect<Info>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Config") {}
