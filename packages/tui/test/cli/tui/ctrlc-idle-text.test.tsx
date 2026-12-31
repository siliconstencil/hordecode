/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitForFrame } from "../../fixture/ctrlc-app"

test("idle Ctrl+C with prompt text still clears the prompt", async () => {
  const app = await mount({})
  try {
    await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
    await app.showDraft("clear me")
    expect(app.setup.captureCharFrame()).toContain("clear me")
    app.setup.mockInput.pressKey("c", { ctrl: true })
    await waitForFrame(app.setup, app.setup.mockInput, (frame) => !frame.includes("clear me"))
    expect(app.setup.renderer.isDestroyed).toBe(false)
    expect(app.aborts).toEqual([])
  } finally {
    await app.cleanup()
  }
})
