import { expect, test } from "bun:test"
import { mount, waitForFrame, waitSettled } from "../../fixture/ctrlc-app"
import { json } from "../../fixture/tui-sdk"

const model = (id: string, name: string) => ({
  id,
  name,
  providerID: "test",
  status: "active",
  capabilities: { input: { text: true }, output: { text: true }, toolcall: true },
  cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
  limit: { context: 100000, output: 1000 },
  options: {},
  variants: {},
})

const respond = (url: URL) => {
  if (url.pathname === "/config/providers")
    return json({
      providers: [
        {
          id: "test",
          name: "Test",
          source: "api",
          env: [],
          options: {},
          models: { stored: model("stored", "Stored Model"), asked: model("asked", "Asked Model") },
        },
      ],
      default: { test: "stored" },
    })
  if (url.pathname === "/agent") return json([{ name: "build", mode: "primary", permission: [], options: {} }])
  if (url.pathname === "/session/dummy/message")
    return json([
      {
        info: {
          id: "msg_1",
          sessionID: "dummy",
          role: "user",
          agent: "build",
          model: { providerID: "test", modelID: "stored" },
          time: { created: 1 },
        },
        parts: [{ id: "prt_1", messageID: "msg_1", sessionID: "dummy", type: "text", text: "hello there" }],
      },
    ])
  return undefined
}

for (const [args, shown] of [
  [{ sessionID: "dummy" }, "Stored Model"],
  [{ sessionID: "dummy", model: "test/asked" }, "Asked Model"],
] as const)
  test(`a session opened with ${JSON.stringify(args)} runs on ${shown}`, async () => {
    const app = await mount({ args, respond })
    try {
      await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("hello there"))
      await Bun.sleep(200)
      expect(await waitForFrame(app.setup, app.setup.mockInput, (frame) => /(Stored|Asked) Model/.test(frame))).toContain(shown)
    } finally {
      app.setup.renderer.destroy()
      await waitSettled(app.task).catch(() => {})
    }
  })
