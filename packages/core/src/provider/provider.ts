// The provider contract of the shared packages; the app's service (packages/opencode/src/provider/provider.ts)
// registers under the same tag and is the only implementation.
import { Context, type Effect } from "effect"
import type { ModelV2 } from "../model"
import type { ProviderV2 } from "../provider"
import { ModelID, ProviderID } from "./schema"

export interface Model {
  readonly id: ModelV2.ID
  readonly providerID: ProviderV2.ID
  readonly limit: { readonly context: number; readonly input?: number; readonly output: number }
}

export interface Interface {
  readonly getModel: (providerID: ProviderV2.ID, modelID: ModelV2.ID) => Effect.Effect<Model, Error>
  readonly resolveModelRef: (ref: string, contextProviderID?: ProviderV2.ID) => Effect.Effect<Model>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Provider") {}

export function parseModel(model: string) {
  const [providerID, ...rest] = model.split("/")
  return {
    providerID: ProviderID.make(providerID),
    modelID: ModelID.make(rest.join("/")),
  }
}
