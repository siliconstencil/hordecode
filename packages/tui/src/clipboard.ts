import { execFile, spawn } from "node:child_process"
import { readFile, rm } from "node:fs/promises"
import { platform, release, tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { Log } from "@opencode-ai/core/util"

const exec = promisify(execFile)
const log = Log.create({ service: "tui.clipboard" })

const CLIPBOARD_TIMEOUT_MS = 5_000
const CLIPBOARD_KILL_TIMEOUT_MS = 1_000

function formatTimeout(ms: number) {
  return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`
}

// Injectable clipboard command runner with a bounded child wait (opencode 1.19.6 packages/tui/src/clipboard.ts:9-21,30-75,99-125).
export type ClipboardCommandOptions = {
  spawn?: typeof spawn
  timeoutMs?: number
  killTimeoutMs?: number
}

export function command(command: string, args: string[] = [], input?: string, options?: ClipboardCommandOptions) {
  const timeoutMs = options?.timeoutMs ?? CLIPBOARD_TIMEOUT_MS
  const killTimeoutMs = options?.killTimeoutMs ?? CLIPBOARD_KILL_TIMEOUT_MS
  return new Promise<Buffer>((resolve, reject) => {
    const child = (options?.spawn ?? spawn)(command, args, {
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
    })
    const output: Buffer[] = []
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let killTimer: ReturnType<typeof setTimeout> | undefined
    const clearTimers = () => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = undefined
      }
    }
    const succeed = (value: Buffer) => {
      if (settled) return
      settled = true
      clearTimers()
      resolve(value)
    }
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      clearTimers()
      reject(error)
    }
    child.on("error", (error) => {
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = undefined
      }
      fail(error)
    })
    child.stdout?.on("data", (chunk: Buffer) => output.push(chunk))
    child.on("close", (code) => {
      if (killTimer) {
        clearTimeout(killTimer)
        killTimer = undefined
      }
      if (code === 0) return succeed(Buffer.concat(output))
      fail(new Error(`${command} exited with code ${code}`))
    })
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timer = undefined
        if (settled) return
        settled = true
        clearTimers()
        reject(new Error(`Clipboard command timed out after ${formatTimeout(timeoutMs)}`))
        child.kill("SIGTERM")
        if (killTimeoutMs > 0) {
          killTimer = setTimeout(() => {
            killTimer = undefined
            child.kill("SIGKILL")
          }, killTimeoutMs)
          killTimer.unref?.()
        }
      }, timeoutMs)
      timer.unref?.()
    }
    if (input !== undefined) child.stdin?.end(input)
  })
}

function writeOsc52(text: string) {
  if (!process.stdout.isTTY) return
  const sequence = `\x1b]52;c;${Buffer.from(text).toString("base64")}\x07`
  const passthrough = `\x1bPtmux;\x1b${sequence}\x1b\\`
  process.stdout.write(process.env.TMUX ? sequence + passthrough : process.env.STY ? passthrough : sequence)
}

export async function read() {
  if (platform() === "darwin") {
    const file = path.join(tmpdir(), "hordecode-clipboard.png")
    try {
      await exec(
        "osascript",
        [
          "-e",
          'set imageData to the clipboard as "PNGf"',
          "-e",
          `set fileRef to open for access POSIX file "${file}" with write permission`,
          "-e",
          "set eof fileRef to 0",
          "-e",
          "write imageData to fileRef",
          "-e",
          "close access fileRef",
        ],
        { timeout: CLIPBOARD_TIMEOUT_MS, killSignal: "SIGKILL" },
      )
      return { data: (await readFile(file)).toString("base64"), mime: "image/png" }
    } catch {
      // Fall through to text clipboard.
    } finally {
      await rm(file, { force: true }).catch(() => {})
    }
  }

  if (platform() === "win32" || release().includes("WSL")) {
    const script =
      "Add-Type -AssemblyName System.Windows.Forms; $img = [System.Windows.Forms.Clipboard]::GetImage(); if ($img) { $ms = New-Object System.IO.MemoryStream; $img.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); [System.Convert]::ToBase64String($ms.ToArray()) }"
    const image = await command("powershell.exe", ["-NonInteractive", "-NoProfile", "-command", script]).catch(
      (error) => {
        log.warn("clipboard read command failed", { error })
        return Buffer.alloc(0)
      },
    )
    if (image.length) return { data: image.toString().trim(), mime: "image/png" }
  }

  if (platform() === "linux") {
    const wayland = await command("wl-paste", ["-t", "image/png"]).catch((error) => {
      log.warn("clipboard read command failed", { error })
      return Buffer.alloc(0)
    })
    if (wayland.length) return { data: wayland.toString("base64"), mime: "image/png" }
    const x11 = await command("xclip", ["-selection", "clipboard", "-t", "image/png", "-o"]).catch((error) => {
      log.warn("clipboard read command failed", { error })
      return Buffer.alloc(0)
    })
    if (x11.length) return { data: x11.toString("base64"), mime: "image/png" }
  }

  const { default: clipboardy } = await import("clipboardy")
  const text = await clipboardy.read().catch((error) => {
    log.warn("clipboard read command failed", { error })
    return undefined
  })
  if (text) return { data: text, mime: "text/plain" }
}

export function copyCommand(
  os: NodeJS.Platform,
  wayland: boolean,
  has: (name: string) => boolean,
): string[] | undefined {
  if (os === "darwin" && has("osascript")) return ["osascript"]
  if (os === "linux" && wayland && has("wl-copy")) return ["wl-copy"]
  if (os === "linux" && has("xclip")) return ["xclip", "-selection", "clipboard"]
  if (os === "linux" && has("xsel")) return ["xsel", "--clipboard", "--input"]
  if (os === "win32" && has("powershell.exe")) {
    return [
      "powershell.exe",
      "-NonInteractive",
      "-NoProfile",
      "-Command",
      "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())",
    ]
  }
}

let copyMethod: Promise<(text: string) => Promise<void>> | undefined

function getCopyMethod() {
  return (copyMethod ??= (async () => {
    const { which } = await import("@opencode-ai/core/util/which")
    const native = copyCommand(platform(), Boolean(process.env.WAYLAND_DISPLAY), (name) => Boolean(which(name)))
    if (native?.[0] === "osascript") {
      return async (text: string) => {
        const escaped = text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')
        await command("osascript", ["-e", `set the clipboard to "${escaped}"`]).catch((error) => {
          log.warn("clipboard write command failed", { error })
        })
      }
    }
    if (native) {
      return async (text: string) => {
        await command(native[0], native.slice(1), text).catch((error) => {
          log.warn("clipboard write command failed", { error })
        })
      }
    }
    return async (text: string) => {
      const { default: clipboardy } = await import("clipboardy")
      await clipboardy.write(text).catch((error) => {
        log.warn("clipboard write command failed", { error })
      })
    }
  })())
}

export async function write(text: string) {
  writeOsc52(text)
  const method = await getCopyMethod()
  await method(text)
}
