/** @jsxImportSource @opentui/solid */
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { onCleanup } from "solid-js"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { TuiConfigProvider } from "../../src/config"
import { KVProvider } from "../../src/context/kv"
import { LanguageProvider } from "../../src/context/language"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { RecapNote } from "../../src/routes/session/recap"
import { tmpdir } from "../fixture/fixture"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { TestTuiContexts } from "../fixture/tui-environment"

test("renders the recap as persistent transcript text without click dismissal", async () => {
  await using tmp = await tmpdir()
  const state = path.join(tmp.path, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")

  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const config = createTuiResolvedConfig({})
    onCleanup(registerOpencodeKeymap(keymap, renderer, config))
    return (
      <TestTuiContexts directory={tmp.path} paths={{ home: tmp.path, state, worktree: tmp.path }}>
        <OpencodeKeymapProvider keymap={keymap}>
          <TuiConfigProvider config={config}>
            <KVProvider>
              <LanguageProvider>
                <ThemeProvider mode="dark">
                  <RecapNote text="recap: Goal is to ship 0.1.9 clean and stable." />
                </ThemeProvider>
              </LanguageProvider>
            </KVProvider>
          </TuiConfigProvider>
        </OpencodeKeymapProvider>
      </TestTuiContexts>
    )
  }

  const app = await testRender(() => <Harness />, { width: 80, height: 10 })
  try {
    const start = Date.now()
    let frame = ""
    while (Date.now() - start < 2000) {
      await app.renderOnce()
      frame = app.captureCharFrame()
      if (frame.includes("recap: Goal is to ship 0.1.9 clean and stable.")) break
      await Bun.sleep(10)
    }
    expect(frame).toContain("recap: Goal is to ship 0.1.9 clean and stable.")
    expect(frame).not.toContain("click to dismiss")

    await app.mockMouse.pressDown(5, 2)
    await app.mockMouse.release(5, 2)
    await app.renderOnce()
    expect(app.captureCharFrame()).toContain("recap: Goal is to ship 0.1.9 clean and stable.")
  } finally {
    app.renderer.destroy()
  }
})
