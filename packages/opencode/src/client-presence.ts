import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Context, Effect, Layer } from "effect"

// An interactive client is attached when an HTTP client holds the global event stream
// (TUI attach, --mini, desktop app, ACP), or when this server runs inside the TUI worker
// (HORDECODE_TUI=1, cli/cmd/tui.ts). A headless `run` subscribes to /event, not /global/event.
export interface Interface {
  readonly attached: () => Effect.Effect<boolean>
  readonly attach: () => Effect.Effect<Effect.Effect<void>>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/ClientPresence") {}

export const layer = Layer.sync(Service)(() => {
  let active = 0
  return Service.of({
    attached: () => Effect.sync(() => active > 0 || process.env["HORDECODE_TUI"] === "1"),
    attach: () =>
      Effect.sync(() => {
        active += 1
        let released = false
        return Effect.sync(() => {
          if (released) return
          released = true
          active = Math.max(0, active - 1)
        })
      }),
  })
})

export const node = LayerNode.make({ service: Service, layer, deps: [] })

export * as ClientPresence from "./client-presence"
