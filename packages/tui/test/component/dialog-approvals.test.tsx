import { afterAll, beforeAll, expect, mock, test } from "bun:test"
import type { TuiPluginApi } from "@opencode-ai/plugin/tui"
import { createTestRenderer } from "@opentui/core/testing"
import { Effect } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Global } from "@opencode-ai/core/global"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { createEventSource, createFetch, directory } from "../fixture/tui-sdk"

type Approval = { permission: string; pattern: string }

let approvals: Approval[] = []
let running = 0
const posts: { path: string; body: any }[] = []
let app: {
  setup: Awaited<ReturnType<typeof createTestRenderer>>
  api: TuiPluginApi
  events: ReturnType<typeof createEventSource>
  task: Promise<void>
}

beforeAll(async () => {
  const setup = await createTestRenderer({ width: 120, height: 34, useThread: false })
  const core = await import("@opentui/core")
  mock.module("@opentui/core", () => ({ ...core, createCliRenderer: async () => setup.renderer }))
  const events = createEventSource()
  const { fetch } = createFetch((url, request) => {
    if (url.pathname === "/permission/approvals") return Response.json(approvals)
    if (request.method !== "POST") return undefined
    return request.text().then((text) => {
      const body = text ? JSON.parse(text) : undefined
      posts.push({ path: url.pathname, body })
      if (url.pathname === "/global/reload") return Response.json({ running })
      if (url.pathname === "/permission/approvals/revoke") {
        approvals = body?.pattern ? approvals.filter((item) => item.pattern !== body.pattern) : []
        return Response.json(approvals)
      }
      return Response.json(true)
    })
  })
  let started!: (api: TuiPluginApi) => void
  const ready = new Promise<TuiPluginApi>((resolve) => (started = resolve))
  const { run } = await import("../../src/app")
  const task = Effect.runPromise(
    run({
      url: "http://test",
      directory,
      config: createTuiResolvedConfig({ plugin_enabled: {} }),
      fetch,
      events: events.source,
      args: {},
      pluginHost: { start: async (input) => started(input.api), dispose: async () => {} },
    }).pipe(Effect.provide(AppNodeBuilder.build(Global.node))),
  )
  app = { setup, api: await ready, events, task }
  await until(() => true)
})

afterAll(async () => {
  app.api.keymap.dispatchCommand("app.exit")
  await app.task
  if (!app.setup.renderer.isDestroyed) app.setup.renderer.destroy()
  mock.restore()
})

async function until(done: () => boolean) {
  for (let i = 0; i < 200; i++) {
    await app.setup.renderOnce()
    if (done()) return
    await Bun.sleep(10)
  }
  throw new Error("not reached:\n" + app.setup.captureCharFrame())
}
const shows = (text: string) => until(() => app.setup.captureCharFrame().includes(text))
const disposed = () =>
  app.events.emit({ directory, payload: { type: "server.instance.disposed", properties: { directory } } } as never)

test("/approvals lists what always allowed and withdraws one row, then all", async () => {
  approvals = [
    { permission: "bash", pattern: "git push *" },
    { permission: "edit", pattern: "/srv/*" },
    { permission: "edit", pattern: "/etc/*" },
  ]
  app.api.keymap.dispatchCommand("permission.approvals")
  await shows("Withdraw all (3)")
  app.setup.mockInput.pressEnter()
  await shows("Withdraw all (2)")
  expect(posts.at(-1)).toMatchObject({
    path: "/permission/approvals/revoke",
    body: { permission: "bash", pattern: "git push *" },
  })
  expect(approvals).toHaveLength(2)
  for (let i = 0; i < 2; i++) app.setup.mockInput.pressArrow("down")
  await until(() => true)
  app.setup.mockInput.pressEnter()
  await shows("nothing is allowed")
  expect(approvals).toEqual([])
})

test("/reload says what it waits for and when it is done", async () => {
  running = 2
  app.api.keymap.dispatchCommand("app.reload")
  await shows("Reload starts when the running work is done")
  disposed()
  await shows("Reloaded:")
})

test("a rebuilt instance gets the switches of this screen again", async () => {
  const sent = () => posts.filter((item) => item.path === "/question/never-ask" && item.body?.enabled === true).length
  app.api.keymap.dispatchCommand("question.never_ask.toggle")
  await until(() => sent() === 1)
  disposed()
  await until(() => sent() === 2)
})
