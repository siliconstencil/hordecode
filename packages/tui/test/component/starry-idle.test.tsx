/** @jsxImportSource @opentui/solid */
// The home starfield stops moving after an idle period or while the
// terminal is unfocused, and moves again on a key press or focus.
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { onCleanup } from "solid-js"
import { TuiConfigProvider } from "../../src/config"
import { KVProvider } from "../../src/context/kv"
import { LanguageProvider } from "../../src/context/language"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import { StarryBackground } from "../../src/component/starry-background"
import { tmpdir } from "../fixture/fixture"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { TestTuiContexts } from "../fixture/tui-environment"

async function setup(tmp: string, idleMs: number) {
  const state = path.join(tmp, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), "{}")
  function Harness() {
    const renderer = useRenderer()
    const keymap = createDefaultOpenTuiKeymap(renderer)
    const config = createTuiResolvedConfig({})
    onCleanup(registerOpencodeKeymap(keymap, renderer, config))
    return (
      <TestTuiContexts directory={tmp} paths={{ home: tmp, state, worktree: tmp }}>
        <OpencodeKeymapProvider keymap={keymap}>
          <TuiConfigProvider config={config}>
            <KVProvider>
              <LanguageProvider>
                <ThemeProvider mode="dark">
                  <StarryBackground animated={() => true} meteor={() => false} idleMs={idleMs} />
                </ThemeProvider>
              </LanguageProvider>
            </KVProvider>
          </TuiConfigProvider>
        </OpencodeKeymapProvider>
      </TestTuiContexts>
    )
  }
  return testRender(() => <Harness />, { width: 400, height: 150 })
}

// Twinkle re-rolls ~0.8 percent of cells every 200 ms and ~0.4 percent of cells hold a star, so a
// 400x150 field changes ~1.9 stars per tick; a 1 s window then shows a change with near certainty.
async function changes(app: Awaited<ReturnType<typeof setup>>, ms: number) {
  const seen = new Set<string>()
  const end = Date.now() + ms
  while (Date.now() < end) {
    await app.renderOnce()
    seen.add(JSON.stringify(app.captureSpans()))
    await Bun.sleep(50)
  }
  return seen.size
}

describe("starfield idle pause", () => {
  test("moves, stops when idle, moves again on a key, stops on blur", async () => {
    await using tmp = await tmpdir()
    const app = await setup(tmp.path, 1500)
    try {
      const initial = await changes(app, 1000)
      await Bun.sleep(1000)
      const idle = await changes(app, 1000)
      await app.mockInput.pressKey("a")
      const afterKey = await changes(app, 1000)
      app.renderer.emit("blur")
      await Bun.sleep(300)
      const blurred = await changes(app, 1000)
      expect({ initial: initial > 1, idle, afterKey: afterKey > 1, blurred }).toEqual({
        initial: true,
        idle: 1,
        afterKey: true,
        blurred: 1,
      })
    } finally {
      app.renderer.destroy()
    }
  }, 20_000)
})
