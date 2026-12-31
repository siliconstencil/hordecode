/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitSettled } from "../../fixture/ctrlc-app"

test("exit timeout cap is bounded when abort never settles", async () => {
  const app = await mount({
    status: { dummy: { type: "busy" } },
    abort: () => new Promise<Response>(() => {}),
  })
  try {
    await app.waitBusy()
    const started = Date.now()
    app.setup.mockInput.pressKey("c", { ctrl: true })
    app.setup.mockInput.pressKey("c", { ctrl: true })
    await waitSettled(app.task, 4000)
    const elapsed = Date.now() - started
    expect(elapsed).toBeGreaterThanOrEqual(1900)
    expect(elapsed).toBeLessThan(3200)
    expect(app.setup.renderer.isDestroyed).toBe(true)
    expect(app.aborts).toEqual(["dummy"])
  } finally {
    await app.cleanup()
  }
})
