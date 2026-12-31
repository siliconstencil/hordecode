/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitForFrame, waitSettled } from "../../fixture/ctrlc-app"
import { json } from "../../fixture/tui-sdk"

test("busy Ctrl+C once aborts the turn, keeps draft and shows the notice; twice exits after abort", async () => {
  let resolveAbort!: () => void
  let destroyedWhenAbortResolved: boolean | undefined
  let setupRef: Awaited<ReturnType<typeof mount>>["setup"] | undefined
  const app = await mount({
    status: { dummy: { type: "busy" } },
    abort: () =>
      new Promise<Response>((resolve) => {
        resolveAbort = () => {
          destroyedWhenAbortResolved = setupRef?.renderer.isDestroyed
          resolve(json(true))
        }
      }),
  })
  setupRef = app.setup
  try {
    await app.waitBusy()
    await app.showDraft("draft text")
    expect(app.setup.captureCharFrame()).toContain("draft text")

    app.setup.mockInput.pressKey("c", { ctrl: true })
    await waitForFrame(app.setup, app.setup.mockInput, (frame) =>
      frame.includes("Interrupted. Press ctrl+c again to exit"),
    )
    expect(app.aborts).toEqual(["dummy"])
    expect(app.setup.renderer.isDestroyed).toBe(false)
    expect(app.setup.captureCharFrame()).toContain("draft text")

    app.setup.mockInput.pressKey("c", { ctrl: true })
    await app.setup.renderOnce()
    await Bun.sleep(40)
    expect(app.setup.renderer.isDestroyed).toBe(false)

    resolveAbort()
    await waitSettled(app.task)
    expect(destroyedWhenAbortResolved).toBe(false)
    expect(app.setup.renderer.isDestroyed).toBe(true)
    expect(app.aborts).toEqual(["dummy"])
  } finally {
    await app.cleanup()
  }
})
