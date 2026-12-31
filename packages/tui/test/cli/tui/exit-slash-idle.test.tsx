/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitForFrame, waitSettled } from "../../fixture/ctrlc-app"

test("/exit while idle exits at once without aborting", async () => {
  const app = await mount({})
  try {
    await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
    const started = Date.now()
    app.setup.mockInput.pressKeys(["/", "e", "x", "i", "t", "\r"])
    await waitSettled(app.task)
    expect(Date.now() - started).toBeLessThan(1000)
    expect(app.setup.renderer.isDestroyed).toBe(true)
    expect(app.aborts).toEqual([])
  } finally {
    await app.cleanup()
  }
})
