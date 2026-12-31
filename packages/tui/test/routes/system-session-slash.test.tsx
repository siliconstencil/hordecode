/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onCleanup } from "solid-js"

// The read-only System session binds a bare "/" (no composer is focused there) to the command palette.
// This proves the keymap accepts "/" as a key and dispatches it to the named command.
test("a bare / key dispatches to the palette command", async () => {
  const ran: string[] = []
  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const offCommands = keymap.registerLayer({
      commands: [{ name: "command.palette.show", run: () => void ran.push("palette") }],
    })
    const offLayer = keymap.registerLayer({
      priority: 1,
      bindings: [{ key: "/", cmd: "command.palette.show" }],
    } as never)
    onCleanup(() => {
      offLayer()
      offCommands()
    })
    return <box />
  }
  const app = await testRender(() => <Harness />)
  try {
    app.mockInput.pressKey("/")
    await Bun.sleep(20)
    expect(ran).toEqual(["palette"])
  } finally {
    app.renderer.destroy()
  }
})
