import { expect, test } from "bun:test"
import path from "node:path"
import { logConsoleErrors } from "../../src/util/console-log"

test("a repeated error is logged once a minute with its number of repeats", () => {
  const lines: [string, number][] = []
  let time = 0
  const original = console.error
  console.error = () => {}
  const restore = logConsoleErrors((text, extra) => lines.push([text, extra.repeats]), () => time)
  try {
    console.error("frame failed", 7)
    console.error("frame failed", 7)
    console.error("other")
    time = 61_000
    console.error("frame failed", 7)
  } finally {
    restore()
    console.error = original
  }
  expect(lines).toEqual([
    ["frame failed 7", 0],
    ["other", 0],
    ["frame failed 7", 1],
  ])
})

// A failed frame is an unhandled rejection, which the test runner would claim, so this runs in its own process.
test("a frame that throws reaches the log with its stack and the process lives on", async () => {
  const script = `
    import { createTestRenderer } from "@opentui/core/testing"
    import { BoxRenderable } from "@opentui/core"
    import { logConsoleErrors } from "./src/util/console-log"
    const setup = await createTestRenderer({ width: 20, height: 5 })
    const lines = []
    console.error = () => {}
    logConsoleErrors((text) => lines.push(text))
    const box = new BoxRenderable(setup.renderer, { width: 5, height: 2 })
    box.render = function brokenFrame() { throw new Error("broken frame") }
    setup.renderer.root.add(box)
    setup.renderer.requestRender()
    await Bun.sleep(150)
    process.stdout.write(JSON.stringify(lines))
    process.exit(0)`
  const child = Bun.spawn([process.execPath, "-e", script], {
    cwd: path.resolve(import.meta.dir, "../.."),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  expect({ err, code }).toEqual({ err: "", code: 0 })
  expect(out).toContain("broken frame")
  expect(out).toContain("brokenFrame")
}, 20_000)
