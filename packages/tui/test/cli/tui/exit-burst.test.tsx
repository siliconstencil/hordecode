/** @jsxImportSource @opentui/solid */
import { expect, mock, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Global } from "@opencode-ai/core/global"
import { createTuiResolvedConfig } from "../../fixture/tui-runtime"
import { createEventSource, createFetch, directory, json } from "../../fixture/tui-sdk"

async function waitForFrame(
  setup: Awaited<ReturnType<typeof createTestRenderer>>,
  input: Awaited<ReturnType<typeof createTestRenderer>>["mockInput"],
  predicate: (frame: string) => boolean,
  timeoutMs = 5000,
) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    if (predicate(frame)) return frame
    if (frame.includes("Providers") || frame.includes("Popular")) {
      input.pressEscape()
      await setup.renderOnce()
    }
    await Bun.sleep(20)
  }
  throw new Error(`timed out waiting for frame; last frame:\n${setup.captureCharFrame()}`)
}

test("/exit typed in one input burst exits the app", async () => {
  const setup = await createTestRenderer({ width: 160, height: 50, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const events = createEventSource()
  const calls = createFetch((url) => {
    if (url.pathname === "/config/providers")
      return json({
        providers: [{ id: "test", name: "Test", source: "api", env: [], models: {}, options: {} }],
        default: {},
      })
    return undefined
  })
  let started!: (api: TuiPluginApi) => void
  const ready = new Promise<TuiPluginApi>((resolve) => {
    started = resolve
  })

  try {
    const { run } = await import("../../../src/app")
    const task = Effect.runPromise(
      run({
        url: "http://test",
        directory,
        config: createTuiResolvedConfig({ plugin_enabled: {} }),
        fetch: calls.fetch,
        events: events.source,
        args: {},
        pluginHost: {
          async start(input) {
            input.runtime.setupSlots(input.api)
            started(input.api)
          },
          async dispose() {},
        },
      }).pipe(Effect.provide(AppNodeBuilder.build(Global.node))),
    )

    await ready
    await waitForFrame(setup, setup.mockInput, (frame) => frame.includes("Ask anything"))

    // One synchronous stdin burst, as when keys coalesce in a single read.
    setup.mockInput.pressKeys(["/", "e", "x", "i", "t", "\r"])
    await setup.renderOnce()

    let settled = false
    let failure: unknown
    void task.then(
      () => (settled = true),
      (error) => {
        failure = error
        settled = true
      },
    )
    const end = Date.now() + 1000
    while (!settled && Date.now() < end) await Bun.sleep(20)
    expect(failure).toBeUndefined()
    if (!settled) throw new Error(`app did not exit after /exit burst:\n${setup.captureCharFrame()}`)
  } finally {
    if (!setup.renderer.isDestroyed) setup.renderer.destroy()
    mock.restore()
  }
})
