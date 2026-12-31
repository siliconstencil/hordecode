/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitForFrame, waitSettled } from "../../fixture/ctrlc-app"
import { json } from "../../fixture/tui-sdk"

test("/exit during a turn shows stopping, cancels the turn, then exits", async () => {
  let resolveAbort!: () => void
  const app = await mount({
    status: { dummy: { type: "busy" } },
    abort: () =>
      new Promise<Response>((resolve) => {
        resolveAbort = () => resolve(json(true))
      }),
  })
  try {
    await app.waitBusy()
    app.setup.mockInput.pressKeys(["/", "e", "x", "i", "t", "\r"])
    await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("Stopping the current turn..."))
    expect(app.aborts).toEqual(["dummy"])
    expect(app.setup.renderer.isDestroyed).toBe(false)

    resolveAbort()
    await waitSettled(app.task)
    expect(app.setup.renderer.isDestroyed).toBe(true)
    expect(app.aborts).toEqual(["dummy"])
  } finally {
    await app.cleanup()
  }
})
