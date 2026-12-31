// Reference: MiMo 0.1.12 packages/opencode/src/cli/cmd/tui/component/background-image.tsx:1-159.
import { RGBA, StyledText } from "@opentui/core"
import type { TextRenderable } from "@opentui/core"
import { Global } from "@opencode-ai/core/global"
import { Log } from "@opencode-ai/core/util"
import { useTerminalDimensions } from "@opentui/solid"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { createEffect, createMemo, createResource, createSignal, For, onCleanup, Show } from "solid-js"
import jpeg from "jpeg-js"
import { PNG } from "pngjs"
import { useKV } from "../context/kv"
import { tint, useTheme } from "../context/theme"
import { useVisualMode } from "../context/visual"
import { allocImageId, detectImageProtocol, kittyClear, kittyDisplay } from "../util/image-protocol"
import { StarryBackground } from "./starry-background"

const HALF_BLOCK = "\u2580"
const IMAGE_ALPHA = 0.45
const MAX_FILE_BYTES = 32 * 1024 * 1024
const MAX_PIXELS = 4096 * 4096
const CACHE_LIMIT = 8

export type BackgroundPixels = {
  data: Uint8Array
  width: number
  height: number
}

const log = Log.create({ service: "tui.background" })

let decodeCache = new Map<string, Promise<BackgroundPixels | undefined>>()
let renderCache = new WeakMap<BackgroundPixels, Map<string, StyledText[]>>()
let warned = new Set<string>()

export function resetBackgroundCache() {
  decodeCache = new Map()
  renderCache = new WeakMap()
  warned = new Set()
}

export function backgroundImagePath(value: unknown, configDir: string): string | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined
  if (value !== path.basename(value) || value === "." || value === "..") return undefined
  return path.join(configDir, "backgrounds", value)
}

export function backgroundMode(filePath: string, protocol: string | undefined): "kitty" | "half-block" {
  if (protocol === "kitty" && path.extname(filePath).toLowerCase() === ".png") return "kitty"
  return "half-block"
}

export async function loadBackgroundImage(filePath: string): Promise<BackgroundPixels | undefined> {
  if (!filePath) return undefined
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(filePath)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    warnOnce(filePath, code === "ENOENT" ? "missing" : "unreadable", filePath)
    return undefined
  }
  if (!info.isFile()) {
    warnOnce(filePath, "unreadable", filePath)
    return undefined
  }
  if (info.size > MAX_FILE_BYTES) {
    warnOnce(filePath, "too-large", filePath)
    return undefined
  }
  // mtimeMs keeps a same-size replacement from returning a stale decode (-CACHE kept).
  const key = `${filePath}\0${info.size}\0${info.mtimeMs}`
  const cached = decodeCache.get(key)
  if (cached) {
    decodeCache.delete(key)
    decodeCache.set(key, cached)
    return cached
  }
  const pending = decodeBackgroundImage(filePath)
  decodeCache.set(key, pending)
  if (decodeCache.size > CACHE_LIMIT) {
    const oldest = decodeCache.keys().next().value
    if (oldest !== undefined) decodeCache.delete(oldest)
  }
  return pending
}

export function renderBackgroundImage(
  pixels: BackgroundPixels,
  width: number,
  height: number,
  background: RGBA,
): StyledText[] {
  if (width <= 0 || height <= 0) return []
  const key = `${width}x${height}:${background.r},${background.g},${background.b},${background.a}`
  let entries = renderCache.get(pixels)
  if (!entries) {
    entries = new Map()
    renderCache.set(pixels, entries)
  }
  const cached = entries.get(key)
  if (cached) return cached
  const content = buildBackgroundRows(pixels, width, height, background)
  entries.set(key, content)
  if (entries.size > CACHE_LIMIT) {
    const oldest = entries.keys().next().value
    if (oldest !== undefined) entries.delete(oldest)
  }
  return content
}

export function BackgroundImage(props: { path: string; animated?: () => boolean; showFallback?: boolean; onReady?: (ready: boolean) => void }) {
  const dimensions = useTerminalDimensions()
  const visual = useVisualMode()
  const { theme } = useTheme()
  const [pixels] = createResource(
    () => props.path,
    (filePath) => loadBackgroundImage(filePath),
  )
  createEffect(() => {
    props.onReady?.(!!pixels())
  })
  onCleanup(() => {
    props.onReady?.(false)
  })
  const [kittyFailed, setKittyFailed] = createSignal(false)
  const protocol = detectImageProtocol()
  if (!protocol) warnOnce("protocol", "unavailable", "using half-block fallback")
  const mode = createMemo(() => backgroundMode(props.path, protocol))
  const useKitty = () => mode() === "kitty" && !kittyFailed()
  const content = createMemo(() => {
    const image = pixels()
    if (!image || useKitty()) return undefined
    return renderBackgroundImage(image, dimensions().width, dimensions().height, theme.background)
  })
  const animated = () => props.animated?.() ?? visual.motion()
  const fallback = () => (props.showFallback === false ? null : <StarryBackground animated={animated} />)
  return (
    <Show when={pixels()} fallback={fallback()}>
      <Show
        when={useKitty()}
        fallback={
          <box
            position="absolute"
            top={0}
            left={0}
            width={dimensions().width}
            height={Math.max(0, dimensions().height - 1)}
            zIndex={-1}
            flexDirection="column"
          >
            <For each={content() ?? []}>{(row) => <StyledBackgroundText content={row} />}</For>
          </box>
        }
      >
        <BackgroundImageKitty
          path={props.path}
          onError={() => {
            setKittyFailed(true)
            warnOnce(`kitty:${props.path}`, "kitty display failed", `${props.path}; using half-block fallback`)
          }}
        />
      </Show>
    </Show>
  )
}

export function HomeBackground(props: { configDir?: string; animated?: () => boolean; showFallback?: boolean; onReady?: (ready: boolean) => void }) {
  const kv = useKV()
  const visual = useVisualMode()
  const animated = () => props.animated?.() ?? visual.motion()
  const file = createMemo(() => backgroundImagePath(kv.get("background_image"), props.configDir ?? Global.Path.config))
  return (
    <Show when={file()} fallback={props.showFallback === false ? null : <StarryBackground animated={animated} />}>
      {(filePath) => (
        <BackgroundImage
          path={filePath()}
          animated={animated}
          showFallback={props.showFallback}
          onReady={props.onReady}
        />
      )}
    </Show>
  )
}

function BackgroundImageKitty(props: { path: string; onError: () => void }) {
  const dimensions = useTerminalDimensions()
  const id = allocImageId()
  let disposed = false
  createEffect(() => {
    const width = dimensions().width
    const height = dimensions().height
    const filePath = props.path
    if (!width || !height || !filePath) return
    kittyClear(id)
    void kittyDisplay({ id, filePath, cols: width, rows: height }).catch(() => {
      if (!disposed) props.onError()
    })
  })
  onCleanup(() => {
    disposed = true
    kittyClear(id)
  })
  return null
}

function StyledBackgroundText(props: { content: StyledText }) {
  let text: TextRenderable | undefined
  createEffect(() => {
    if (!text) return
    text.content = props.content
  })
  return (
    <text
      ref={(item: TextRenderable) => {
        text = item
        item.content = props.content
      }}
      width="100%"
      height={1}
      wrapMode="none"
      selectable={false}
    />
  )
}

function buildBackgroundRows(
  pixels: BackgroundPixels,
  width: number,
  height: number,
  background: RGBA,
): StyledText[] {
  const targetWidth = width
  const targetHeight = height * 2
  const ratio = Math.max(targetWidth / pixels.width, targetHeight / pixels.height)
  const offsetX = (pixels.width * ratio - targetWidth) / 2
  const offsetY = (pixels.height * ratio - targetHeight) / 2
  return Array.from({ length: height }, (_, y) => {
    const chunks = Array.from({ length: width }, (_, x) => {
      const top = samplePixel(pixels, (offsetX + x) / ratio, (offsetY + y * 2) / ratio)
      const bottom = samplePixel(pixels, (offsetX + x) / ratio, (offsetY + y * 2 + 1) / ratio)
      return {
        __isChunk: true as const,
        text: HALF_BLOCK,
        fg: top.a < 16 ? background : tint(background, RGBA.fromInts(top.r, top.g, top.b, top.a), IMAGE_ALPHA),
        bg: bottom.a < 16 ? background : tint(background, RGBA.fromInts(bottom.r, bottom.g, bottom.b, bottom.a), IMAGE_ALPHA),
        attributes: 0,
      }
    })
    return new StyledText(chunks)
  })
}

function samplePixel(pixels: BackgroundPixels, sx: number, sy: number) {
  const x = Math.max(0, Math.min(pixels.width - 1, Math.floor(sx)))
  const y = Math.max(0, Math.min(pixels.height - 1, Math.floor(sy)))
  const index = (y * pixels.width + x) * 4
  return {
    r: pixels.data[index] ?? 0,
    g: pixels.data[index + 1] ?? 0,
    b: pixels.data[index + 2] ?? 0,
    a: pixels.data[index + 3] ?? 0,
  }
}

async function decodeBackgroundImage(filePath: string): Promise<BackgroundPixels | undefined> {
  const kind = imageKind(filePath)
  if (!kind) {
    warnOnce(filePath, "unsupported", filePath)
    return undefined
  }
  let buffer: Buffer
  try {
    buffer = await readFile(filePath)
  } catch {
    warnOnce(filePath, "unreadable", filePath)
    return undefined
  }
  const dimensions = kind === "png" ? pngDimensions(buffer) : jpegDimensions(buffer)
  if (!dimensions) {
    warnOnce(filePath, "invalid", filePath)
    return undefined
  }
  if (dimensions.width * dimensions.height > MAX_PIXELS) {
    warnOnce(filePath, "too-large", filePath)
    return undefined
  }
  try {
    const image = kind === "png" ? PNG.sync.read(buffer) : jpeg.decode(buffer, { useTArray: true })
    const width = image.width
    const height = image.height
    if (!width || !height || width !== dimensions.width || height !== dimensions.height) {
      warnOnce(filePath, "invalid", filePath)
      return undefined
    }
    if (width * height > MAX_PIXELS || image.data.length < width * height * 4) {
      warnOnce(filePath, "invalid", filePath)
      return undefined
    }
    return {
      data: image.data instanceof Uint8Array ? image.data : new Uint8Array(image.data),
      width,
      height,
    }
  } catch {
    warnOnce(filePath, "invalid", filePath)
    return undefined
  }
}

function imageKind(filePath: string): "png" | "jpeg" | undefined {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === ".png") return "png"
  if (ext === ".jpg" || ext === ".jpeg") return "jpeg"
  return undefined
}

function pngDimensions(buffer: Buffer) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (buffer.length < 24 || !signature.every((byte, index) => buffer[index] === byte)) return undefined
  if (buffer.readUInt32BE(8) !== 13 || buffer.toString("ascii", 12, 16) !== "IHDR") return undefined
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (!width || !height) return undefined
  return { width, height }
}

function jpegDimensions(buffer: Buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return undefined
  let offset = 2
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) return undefined
    while (offset < buffer.length && buffer[offset] === 0xff) offset++
    if (offset >= buffer.length) return undefined
    const marker = buffer[offset]
    offset++
    if (!marker) return undefined
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > buffer.length) return undefined
    const length = buffer.readUInt16BE(offset)
    if (length < 2 || offset + length > buffer.length) return undefined
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSof) {
      if (length < 7) return undefined
      const height = buffer.readUInt16BE(offset + 3)
      const width = buffer.readUInt16BE(offset + 5)
      if (!width || !height) return undefined
      return { width, height }
    }
    offset += length
  }
  return undefined
}

function warnOnce(key: string, reason: string, detail: string) {
  if (warned.has(key)) return
  warned.add(key)
  log.warn(`background image ${reason}: ${detail}`)
}
