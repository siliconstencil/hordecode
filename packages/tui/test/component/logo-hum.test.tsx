/** @jsxImportSource @opentui/solid */
// Holding the home-screen logo starts a looping "charge" hum; it must
// stop when the button is released (and when a hold is never released), not run until the TUI exits.
import { testRender } from "@opentui/solid"
import { describe, expect, mock, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"

const calls: string[] = []
mock.module("../../src/util/sound", () => ({
  start: () => calls.push("start"),
  stop: () => calls.push("stop"),
  pulse: () => calls.push("pulse"),
  dispose: () => calls.push("dispose"),
}))

const { createDefaultOpenTuiKeymap } = await import("@opentui/keymap/opentui")
const { useRenderer } = await import("@opentui/solid")
const { onCleanup } = await import("solid-js")
const { TuiConfigProvider } = await import("../../src/config")
const { LanguageProvider } = await import("../../src/context/language")
const { OpencodeKeymapProvider, registerOpencodeKeymap } = await import("../../src/keymap")
const { createTuiResolvedConfig } = await import("../fixture/tui-runtime")
const { KVProvider } = await import("../../src/context/kv")
const { ThemeProvider } = await import("../../src/context/theme")
const { HordecodeLogo } = await import("../../src/component/logo")

async function render(tmp: string) {
  const state = path.join(tmp, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), JSON.stringify({ animations_enabled: false }))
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
                  <HordecodeLogo />
                </ThemeProvider>
              </LanguageProvider>
            </KVProvider>
          </TuiConfigProvider>
        </OpencodeKeymapProvider>
      </TestTuiContexts>
    )
  }
  const app = await testRender(() => <Harness />, { width: 120, height: 12 })
  let rows: string[] = []
  let y = -1
  const end = Date.now() + 3000
  while (y < 0 && Date.now() < end) {
    await app.renderOnce()
    rows = app.captureCharFrame().split("\n")
    y = rows.findIndex((row) => row.trim().length > 0)
    if (y < 0) await Bun.sleep(20)
  }
  if (y < 0) throw new Error("logo never rendered")
  const x = rows[y]!.search(/\S/)
  return { app, x, y }
}

async function hold(app: Awaited<ReturnType<typeof render>>["app"], ms: number) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    await app.renderOnce()
    await Bun.sleep(16)
  }
}

describe("logo hum", () => {
  test("the charge hum stops when the press is released", async () => {
    await using tmp = await tmpdir()
    const { app, x, y } = await render(tmp.path)
    try {
      calls.length = 0
      await app.mockMouse.pressDown(x, y)
      await hold(app, 300)
      expect(calls).toContain("start")
      const before = calls.lastIndexOf("start")
      await app.mockMouse.release(x, y)
      await hold(app, 100)
      expect(calls.slice(before + 1)).toContain("stop")
    } finally {
      app.renderer.destroy()
    }
  })

  test("a hold whose release is never seen stops humming on its own", async () => {
    await using tmp = await tmpdir()
    const { app, x, y } = await render(tmp.path)
    try {
      calls.length = 0
      await app.mockMouse.pressDown(x, y)
      await hold(app, 7_000)
      const before = calls.lastIndexOf("start")
      expect(before).toBeGreaterThanOrEqual(0)
      expect(calls.slice(before + 1)).toContain("stop")
    } finally {
      app.renderer.destroy()
    }
  }, 20_000)
})
