/** @jsxImportSource @opentui/solid */
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Global } from "@opencode-ai/core/global"
import type { GlobalEvent, SessionStatus } from "@opencode-ai/sdk/v2"
import type { Args } from "../../src/context/args"
import { resetPromptStash } from "../../src/component/prompt"
import { createTuiResolvedConfig } from "./tui-runtime"
import { createEventSource, createFetch, directory, json } from "./tui-sdk"

export const session = {
  id: "dummy",
  title: "Demo session",
  slug: "dummy",
  projectID: "project",
  directory,
  version: "0.0.0-test",
  time: { created: 0, updated: 0 },
}

export async function waitForFrame(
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

export async function waitSettled(task: Promise<void>, timeoutMs = 4000) {
  let settled = false
  let failure: unknown
  void task.then(
    () => (settled = true),
    (error) => {
      failure = error
      settled = true
    },
  )
  const end = Date.now() + timeoutMs
  while (!settled && Date.now() < end) await Bun.sleep(20)
  if (!settled) throw new Error("app did not settle")
  if (failure) throw failure
}

export async function mount(options: {
  status?: Record<string, SessionStatus>
  abort?: () => Promise<Response> | Response
  predict?: string
  state?: string
  args?: Args
  respond?: (url: URL) => Response | undefined
}) {
  resetPromptStash()
  const setup = await createTestRenderer({ width: 160, height: 50, useThread: false })
  const events = createEventSource()
  const aborts: string[] = []
  const requests: string[] = []
  const calls = createFetch((url) => {
    const response = options.respond?.(url)
    if (response) return response
    if (url.pathname === "/session/status") return json(options.status ?? {})
    const abort = url.pathname.match(/^\/session\/([^/]+)\/abort$/)
    if (abort) {
      aborts.push(abort[1]!)
      return options.abort ? options.abort() : json(true)
    }
    if (url.pathname === "/session") return json([session])
    if (url.pathname === "/session/dummy") return json(session)
    if (url.pathname === "/session/dummy/predict") return json({ prediction: options.predict ?? "" })
    if (url.pathname.startsWith("/session/dummy/")) return json([])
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
  const { run } = await import("../../src/app")
  const task = Effect.runPromise(
    run({
      url: "http://test",
      directory,
      config: createTuiResolvedConfig({ plugin_enabled: {} }),
      fetch: (async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        requests.push(`${input instanceof Request ? input.method : (init?.method ?? "GET")} ${url.pathname}`)
        return calls.fetch(input, init)
      }) as typeof globalThis.fetch,
      events: events.source,
      args: options.args ?? { continue: true },
      createRenderer: async () => setup.renderer,
      pluginHost: {
        async start(input) {
          input.runtime.setupSlots(input.api)
          started(input.api)
        },
        async dispose() {},
      },
    }).pipe(
      Effect.provide(
        AppNodeBuilder.build(
          Global.node,
          options.state ? [[Global.node, Global.layerWith({ state: options.state })]] : [],
        ),
      ),
    ),
  )
  await ready
  return {
    setup,
    task,
    aborts,
    requests,
    async emitStatus(status: SessionStatus) {
      return this.emitEvent("session.status", { sessionID: "dummy", status })
    },
    async emitEvent(type: string, properties: object) {
      const payload = {
        directory,
        project: "proj_test",
        payload: { id: `evt-${type}-${Date.now()}`, type, properties },
      } as GlobalEvent
      const end = Date.now() + 2000
      while (Date.now() < end) {
        try {
          events.emit(payload)
          return
        } catch {
          await Bun.sleep(10)
        }
      }
      throw new Error("event source not ready")
    },
    async showDraft(text: string) {
      await setup.mockInput.typeText(text)
      await setup.renderOnce()
    },
    async waitBusy() {
      await waitForFrame(setup, setup.mockInput, (frame) => frame.includes("switch mode"))
      await this.emitStatus({ type: "busy" })
      await waitForFrame(setup, setup.mockInput, (frame) => frame.includes("esc") && frame.includes("interrupt"))
    },
    async cleanup() {
      if (!setup.renderer.isDestroyed) setup.renderer.destroy()
      await task.catch(() => {})
      await Bun.sleep(50)
      resetPromptStash()
    },
  }
}
