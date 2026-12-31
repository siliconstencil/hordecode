/** @jsxImportSource @opentui/solid */
import { TextareaRenderable } from "@opentui/core"
import { expect, test } from "bun:test"
import fs from "fs/promises"
import os from "os"
import path from "path"
import { mount, waitForFrame } from "../../fixture/ctrlc-app"

const RECALLED = "Reply exactly: TWO.Z"

test("up on a fresh home renders the recalled history entry", async () => {
  const state = await fs.mkdtemp(path.join(os.tmpdir(), "home-history-"))
  await fs.writeFile(path.join(state, "prompt-history.jsonl"), JSON.stringify({ input: RECALLED, parts: [] }) + "\n")
  const app = await mount({ state })
  try {
    await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("switch mode"))
    await Bun.sleep(200)
    await app.setup.mockInput.pressKeys(["/", "n", "e", "w", "\r"])
    await waitForFrame(app.setup, app.setup.mockInput, (frame) => frame.includes("Ask anything"))
    await app.setup.mockInput.pressArrow("up")
    await Bun.sleep(100)
    await app.setup.renderOnce()
    const editor = app.setup.renderer.currentFocusedEditor as TextareaRenderable | undefined
    const frame = app.setup.captureCharFrame()
    expect(editor?.plainText).toBe(RECALLED)
    expect(frame).toContain(RECALLED)
    expect(frame).not.toContain("Ask anything")

    await app.setup.mockInput.typeText("Q")
    await Bun.sleep(50)
    await app.setup.renderOnce()
    expect(editor?.plainText).toBe("Q")
    expect(app.setup.captureCharFrame()).toContain("Q")
  } finally {
    await app.cleanup()
  }
})
