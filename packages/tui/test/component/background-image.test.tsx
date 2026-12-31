/** @jsxImportSource @opentui/solid */
import { RGBA } from "@opentui/core"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { testRender, useRenderer } from "@opentui/solid"
import { beforeEach, describe, expect, test } from "bun:test"
import { chmod, mkdir } from "node:fs/promises"
import path from "node:path"
import { onCleanup } from "solid-js"
import { TuiConfigProvider } from "../../src/config"
import { KVProvider, useKV } from "../../src/context/kv"
import { LanguageProvider } from "../../src/context/language"
import { ThemeProvider } from "../../src/context/theme"
import { OpencodeKeymapProvider, registerOpencodeKeymap } from "../../src/keymap"
import {
  backgroundImagePath,
  backgroundMode,
  HomeBackground,
  loadBackgroundImage,
  renderBackgroundImage,
  resetBackgroundCache,
} from "../../src/component/background-image"
import { tmpdir } from "../fixture/fixture"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { TestTuiContexts } from "../fixture/tui-environment"

const PNG_2X2 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAGElEQVR4AQXBAQEAAAjDIG7/zhNE0k3CAz7tBf7utunjAAAAAElFTkSuQmCC",
  "base64",
)
const JPEG_2X2 = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wCEAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSgBBwcHCggKEwoKEygaFhooKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKP/AABEIAAIAAgMBEQACEQEDEQH/xAGiAAABBQEBAQEBAQAAAAAAAAAAAQIDBAUGBwgJCgsQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+gEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoLEQACAQIEBAMEBwUEBAABAncAAQIDEQQFITEGEkFRB2FxEyIygQgUQpGhscEJIzNS8BVictEKFiQ04SXxFxgZGiYnKCkqNTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqCg4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2dri4+Tl5ufo6ery8/T19vf4+fr/2gAMAwEAAhEDEQA/APWPAGnWU3gTw3LNZ20kj6bbMztEpLExLkk45NfinFs5Uc+x1Kk+WMa1RJLRJKckkktkuiNVlmDxC9tWoxlOWrbim23q221dtvVt7n//2Q==",
  "base64",
)

const savedEnv = {
  TERM: process.env.TERM,
  TERM_PROGRAM: process.env.TERM_PROGRAM,
  KITTY_WINDOW_ID: process.env.KITTY_WINDOW_ID,
  GHOSTTY_RESOURCES_DIR: process.env.GHOSTTY_RESOURCES_DIR,
}

function plainTerminal() {
  process.env.TERM = "xterm-256color"
  delete process.env.TERM_PROGRAM
  delete process.env.KITTY_WINDOW_ID
  delete process.env.GHOSTTY_RESOURCES_DIR
}

function restoreEnv() {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

async function setup(tmp: string, configDir: string, kv: Record<string, unknown>) {
  const state = path.join(tmp, "state")
  await mkdir(state, { recursive: true })
  await Bun.write(path.join(state, "kv.json"), JSON.stringify(kv))
  let controls: ReturnType<typeof useKV> | undefined
  function Capture() {
    const kvContext = useKV()
    controls = kvContext
    return <HomeBackground configDir={configDir} />
  }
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
                  <Capture />
                </ThemeProvider>
              </LanguageProvider>
            </KVProvider>
          </TuiConfigProvider>
        </OpencodeKeymapProvider>
      </TestTuiContexts>
    )
  }
  const app = await testRender(() => <Harness />, { width: 400, height: 150 })
  return { app, controls: () => controls }
}

describe("background image path and mode", () => {
  test("maps a kv basename under config/backgrounds and rejects traversal", () => {
    expect(backgroundImagePath("photo.png", "/cfg")).toBe(path.join("/cfg", "backgrounds", "photo.png"))
    expect(backgroundImagePath(undefined, "/cfg")).toBeUndefined()
    expect(backgroundImagePath("", "/cfg")).toBeUndefined()
    expect(backgroundImagePath("../photo.png", "/cfg")).toBeUndefined()
    expect(backgroundImagePath("dir/photo.png", "/cfg")).toBeUndefined()
    expect(backgroundImagePath("/abs/photo.png", "/cfg")).toBeUndefined()
  })

  test("uses kitty only for png on a kitty-capable terminal and half-block otherwise", () => {
    expect(backgroundMode("a.png", "kitty")).toBe("kitty")
    expect(backgroundMode("a.PNG", "kitty")).toBe("kitty")
    expect(backgroundMode("a.jpg", "kitty")).toBe("half-block")
    expect(backgroundMode("a.png", undefined)).toBe("half-block")
  })
})

describe("background image loader", () => {
  beforeEach(() => resetBackgroundCache())

  test("decodes png and jpeg once and returns the cached pixels", async () => {
    await using tmp = await tmpdir()
    const png = path.join(tmp.path, "pic.png")
    const jpeg = path.join(tmp.path, "pic.jpg")
    await Bun.write(png, PNG_2X2)
    await Bun.write(jpeg, JPEG_2X2)
    const first = await loadBackgroundImage(png)
    const second = await loadBackgroundImage(png)
    expect(first?.width).toBe(2)
    expect(first?.height).toBe(2)
    expect(second).toBe(first)
    const jpg = await loadBackgroundImage(jpeg)
    expect(jpg?.width).toBe(2)
    expect(jpg?.height).toBe(2)
  })

  test("rejects each failure before decoding and returns undefined", async () => {
    await using tmp = await tmpdir()
    const missing = path.join(tmp.path, "missing.png")
    const unreadable = path.join(tmp.path, "unreadable.png")
    await Bun.write(unreadable, PNG_2X2)
    await chmod(unreadable, 0o000)
    const text = path.join(tmp.path, "notes.txt")
    await Bun.write(text, "not an image")
    const huge = path.join(tmp.path, "huge.png")
    const header = Buffer.alloc(33)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0)
    header.writeUInt32BE(13, 8)
    header.write("IHDR", 12, "ascii")
    header.writeUInt32BE(8000, 16)
    header.writeUInt32BE(8000, 20)
    header[24] = 8
    header[25] = 6
    await Bun.write(huge, header)
    const corruptPng = path.join(tmp.path, "corrupt.png")
    await Bun.write(corruptPng, "not a png")
    const corruptJpeg = path.join(tmp.path, "corrupt.jpg")
    await Bun.write(corruptJpeg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]))
    const originalWrite = process.stderr.write
    let output = ""
    process.stderr.write = ((chunk: string | Uint8Array) => {
      output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
      return true
    }) as unknown as typeof process.stderr.write
    try {
      const files = [missing, unreadable, text, huge, corruptPng, corruptJpeg]
      for (const file of files) expect(await loadBackgroundImage(file)).toBeUndefined()
      for (const file of files) expect(await loadBackgroundImage(file)).toBeUndefined()
      const warnings = output.split("\n").filter((line) => line.includes("background image"))
      expect(warnings.length).toBe(6)
      for (const file of files) expect(warnings.filter((line) => line.includes(file)).length).toBe(1)
    } finally {
      process.stderr.write = originalWrite
      await chmod(unreadable, 0o600)
    }
  })

  test("caches rendered pixels per size and background", async () => {
    await using tmp = await tmpdir()
    const png = path.join(tmp.path, "pic.png")
    await Bun.write(png, PNG_2X2)
    const pixels = await loadBackgroundImage(png)
    expect(pixels).toBeDefined()
    if (!pixels) return
    const bg = RGBA.fromInts(10, 20, 30, 255)
    const a = renderBackgroundImage(pixels, 20, 10, bg)
    const b = renderBackgroundImage(pixels, 20, 10, bg)
    const c = renderBackgroundImage(pixels, 30, 10, bg)
    expect(b).toBe(a)
    expect(c).not.toBe(a)
  })
})

type FrameApp = {
  renderOnce: () => Promise<unknown>
  captureCharFrame: () => string
  captureSpans: () => { lines: readonly { spans: readonly { bg: RGBA }[] }[] }
}

function captureText(app: FrameApp) {
  return app.captureCharFrame()
}

function hasImageColor(app: FrameApp) {
  return app.captureSpans().lines.some((line) =>
    line.spans.some((span) => {
      const max = Math.max(span.bg.r, span.bg.g, span.bg.b)
      const min = Math.min(span.bg.r, span.bg.g, span.bg.b)
      return span.bg.a > 0 && max > 0.25 && max - min > 0.15
    }),
  )
}

async function waitFor(
  app: FrameApp,
  check: (state: { frame: string; painted: boolean }) => boolean,
  timeout = 2000,
) {
  const deadline = Date.now() + timeout
  let state = { frame: "", painted: false }
  while (Date.now() < deadline) {
    await app.renderOnce()
    state = { frame: captureText(app), painted: hasImageColor(app) }
    if (check(state)) return state
    await Bun.sleep(25)
  }
  return state
}

describe("home background wiring", () => {
  beforeEach(() => {
    resetBackgroundCache()
    plainTerminal()
  })

  test("renders the kv-selected png, clears back to the starfield, and restores from kv after restart", async () => {
    await using tmp = await tmpdir()
    const configDir = path.join(tmp.path, "config")
    const backgrounds = path.join(configDir, "backgrounds")
    await mkdir(backgrounds, { recursive: true })
    await Bun.write(path.join(backgrounds, "pic.png"), PNG_2X2)
    const first = await setup(tmp.path, configDir, { background_image: "pic.png" })
    try {
      expect((await waitFor(first.app, (state) => state.painted)).painted).toBe(true)
      const kv = first.controls()
      expect(kv).toBeDefined()
      kv?.set("background_image", undefined)
      const cleared = await waitFor(
        first.app,
        (state) => !state.painted && /[\u2726\u2727\u2736\u00b7\u2022]/.test(state.frame),
      )
      expect(kv?.get("background_image")).toBeUndefined()
      expect(cleared.painted).toBe(false)
      expect(cleared.frame).not.toContain("\u2580")
      expect(cleared.frame).toMatch(/[\u2726\u2727\u2736\u00b7\u2022]/)
      kv?.set("background_image", "pic.png")
      expect((await waitFor(first.app, (state) => state.painted)).painted).toBe(true)
      await first.app.resize(120, 40)
      expect((await waitFor(first.app, (state) => state.painted)).painted).toBe(true)
    } finally {
      first.app.renderer.destroy()
    }
    const second = await setup(tmp.path, configDir, { background_image: "pic.png" })
    try {
      expect((await waitFor(second.app, (state) => state.painted)).painted).toBe(true)
    } finally {
      second.app.renderer.destroy()
      restoreEnv()
    }
  })

  test("warns once when the terminal has no image protocol", async () => {
    await using tmp = await tmpdir()
    const configDir = path.join(tmp.path, "config")
    const backgrounds = path.join(configDir, "backgrounds")
    await mkdir(backgrounds, { recursive: true })
    await Bun.write(path.join(backgrounds, "pic.png"), PNG_2X2)
    const originalWrite = process.stderr.write
    let output = ""
    process.stderr.write = ((chunk: string | Uint8Array) => {
      output += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString()
      return true
    }) as unknown as typeof process.stderr.write
    try {
      const app = await setup(tmp.path, configDir, { background_image: "pic.png" })
      try {
        expect((await waitFor(app.app, (state) => state.painted)).painted).toBe(true)
      } finally {
        app.app.renderer.destroy()
        restoreEnv()
      }
    } finally {
      process.stderr.write = originalWrite
    }
    const lines = output.split("\n").filter((line) => line.includes("using half-block fallback"))
    expect(lines.length).toBe(1)
  })

  test("falls back to the default when the selected file is missing", async () => {
    await using tmp = await tmpdir()
    const configDir = path.join(tmp.path, "config")
    await mkdir(path.join(configDir, "backgrounds"), { recursive: true })
    const app = await setup(tmp.path, configDir, { background_image: "missing.png" })
    try {
      const state = await waitFor(app.app, ({ frame, painted }) => !painted && /[\u2726\u2727\u2736\u00b7\u2022]/.test(frame))
      expect(state.painted).toBe(false)
      expect(state.frame).not.toContain("\u2580")
    } finally {
      app.app.renderer.destroy()
      restoreEnv()
    }
  })
})
