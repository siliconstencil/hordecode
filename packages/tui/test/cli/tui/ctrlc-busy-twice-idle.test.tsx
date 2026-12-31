/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitForFrame, waitSettled } from "../../fixture/ctrlc-app"

test("busy Ctrl+C twice exits instead of clearing the kept draft after the turn stops", async () => {
  const app = await mount({ status: { dummy: { type: "busy" } } })
  try {
    await app.waitBusy()
    await app.showDraft("kept text")
    app.setup.mockInput.pressKey("c", { ctrl: true })
    await waitForFrame(app.setup, app.setup.mockInput, (frame) =>
      frame.includes("Interrupted. Press ctrl+c again to exit"),
    )
    await app.emitStatus({ type: "idle" })
    await Bun.sleep(20)
    await app.setup.renderOnce()
    await Bun.sleep(20)
    app.setup.mockInput.pressKey("c", { ctrl: true })
    await waitSettled(app.task)
    expect(app.setup.renderer.isDestroyed).toBe(true)
    expect(app.aborts).toEqual(["dummy"])
  } finally {
    await app.cleanup()
  }
})
