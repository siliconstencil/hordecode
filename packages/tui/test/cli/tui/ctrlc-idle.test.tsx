/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { mount, waitForFrame, waitSettled } from "../../fixture/ctrlc-app"

test("idle Ctrl+C on the empty prompt asks for a second press, then exits", async () => {
  const app = await mount({})
  try {
    await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
    app.setup.mockInput.pressKey("c", { ctrl: true })
    const frame = await waitForFrame(app.setup, app.setup.mockInput, (frame) =>
      frame.includes("Press ctrl+c again to exit"),
    )
    const footer = frame.split("\n").find((line) => line.includes("Press ctrl+c again to exit")) ?? ""
    expect(footer).toMatch(/exit\s+tab switch mode/)
    expect(footer).not.toContain("exittab")
    expect(app.setup.renderer.isDestroyed).toBe(false)
    expect(app.aborts).toEqual([])

    app.setup.mockInput.pressKey("c", { ctrl: true })
    await waitSettled(app.task)
    expect(app.setup.renderer.isDestroyed).toBe(true)
  } finally {
    await app.cleanup()
  }
})
