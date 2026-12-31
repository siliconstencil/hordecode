import { EOL } from "os"
import { Schema } from "effect"
import { logo as glyphs } from "./logo"

export class CancelledError extends Schema.TaggedErrorClass<CancelledError>()("UICancelledError", {}) {}

export const Style = {
  TEXT_HIGHLIGHT: "\x1b[96m",
  TEXT_HIGHLIGHT_BOLD: "\x1b[96m\x1b[1m",
  TEXT_DIM: "\x1b[90m",
  TEXT_DIM_BOLD: "\x1b[90m\x1b[1m",
  TEXT_NORMAL: "\x1b[0m",
  TEXT_NORMAL_BOLD: "\x1b[1m",
  TEXT_WARNING: "\x1b[93m",
  TEXT_WARNING_BOLD: "\x1b[93m\x1b[1m",
  TEXT_DANGER: "\x1b[91m",
  TEXT_DANGER_BOLD: "\x1b[91m\x1b[1m",
  TEXT_SUCCESS: "\x1b[92m",
  TEXT_SUCCESS_BOLD: "\x1b[92m\x1b[1m",
  TEXT_INFO: "\x1b[94m",
  TEXT_INFO_BOLD: "\x1b[94m\x1b[1m",
}

const reset = "\x1b[0m"
const fg24 = (r: number, g: number, b: number) => `\x1b[38;2;${r};${g};${b}m`
const bg24 = (r: number, g: number, b: number) => `\x1b[48;2;${r};${g};${b}m`

const hasTrueColor = () => {
  const ct = process.env.COLORTERM
  return ct === "truecolor" || ct === "24bit"
}

const BRAND = {
  horde: { r: 163, g: 32, b: 32 },
  code: { r: 245, g: 239, b: 237 },
  bg: { r: 15, g: 10, b: 10 },
  shadowDark: { r: 25, g: 12, b: 12 },
  shadowMid: { r: 45, g: 20, b: 18 },
  shadowLight: { r: 55, g: 48, b: 47 },
}

export function println(...message: string[]) {
  print(...message)
  process.stderr.write(EOL)
}

export function print(...message: string[]) {
  blank = false
  const text = message.join(" ")
  process.stderr.write(colored(process.env, process.stderr.isTTY) ? text : text.replace(/\x1b\[[\d;]*m/g, ""))
}

// Hordecode-own: line output carries no color codes with NO_COLOR (https://no-color.org) or into a file or pipe;
// FORCE_COLOR keeps them there. opencode 1.19.6 and 2.5.0 cli/ui.ts always write them. The full screen keeps its
// theme colors, which carry meaning.
export function colored(env: Record<string, string | undefined>, tty: boolean | undefined) {
  if (env.NO_COLOR) return false
  if (env.FORCE_COLOR) return env.FORCE_COLOR !== "0"
  return tty === true
}

let blank = false
export function empty() {
  if (blank) return
  println("" + Style.TEXT_NORMAL)
  blank = true
}

export function logo(pad?: string) {
  if (!process.stdout.isTTY && !process.stderr.isTTY) {
    const result: string[] = []
    glyphs.left.forEach((row, index) => {
      if (pad) result.push(pad)
      result.push(row)
      result.push(" ")
      result.push(glyphs.right[index] ?? "")
      result.push(EOL)
    })
    return result.join("").trimEnd()
  }

  const result: string[] = []
  const tc = hasTrueColor()
  const left = tc
    ? {
        fg: fg24(BRAND.horde.r, BRAND.horde.g, BRAND.horde.b),
        shadow: fg24(BRAND.shadowDark.r, BRAND.shadowDark.g, BRAND.shadowDark.b),
        bg: bg24(BRAND.shadowDark.r, BRAND.shadowDark.g, BRAND.shadowDark.b),
      }
    : {
        fg: "\x1b[91m",
        shadow: "\x1b[38;5;52m",
        bg: "\x1b[48;5;52m",
      }
  const right = tc
    ? {
        fg: fg24(BRAND.code.r, BRAND.code.g, BRAND.code.b),
        shadow: fg24(BRAND.shadowLight.r, BRAND.shadowLight.g, BRAND.shadowLight.b),
        bg: bg24(BRAND.shadowLight.r, BRAND.shadowLight.g, BRAND.shadowLight.b),
      }
    : {
        fg: "\x1b[97m",
        shadow: "\x1b[38;5;248m",
        bg: "\x1b[48;5;248m",
      }
  const gap = " "
  const draw = (line: string, fg: string, shadow: string, bg: string) => {
    const parts: string[] = []
    for (const char of line) {
      if (char === "_") {
        parts.push(bg, " ", reset)
        continue
      }
      if (char === "^") {
        parts.push(fg, bg, "▀", reset)
        continue
      }
      if (char === "~") {
        parts.push(shadow, "▀", reset)
        continue
      }
      if (char === " ") {
        parts.push(" ")
        continue
      }
      parts.push(fg, char, reset)
    }
    return parts.join("")
  }
  glyphs.left.forEach((row, index) => {
    if (pad) result.push(pad)
    result.push(draw(row, left.fg, left.shadow, left.bg))
    result.push(gap)
    const other = glyphs.right[index] ?? ""
    result.push(draw(other, right.fg, right.shadow, right.bg))
    result.push(EOL)
  })
  return result.join("").trimEnd()
}

export async function input(prompt: string): Promise<string> {
  const readline = require("readline")
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  })

  return new Promise((resolve) => {
    rl.question(prompt, (answer: string) => {
      rl.close()
      resolve(answer.trim())
    })
  })
}

export function error(message: string) {
  if (message.startsWith("Error: ")) {
    message = message.slice("Error: ".length)
  }
  println(Style.TEXT_DANGER_BOLD + "Error: " + Style.TEXT_NORMAL + message)
}

export function markdown(text: string): string {
  return text
}

export * as UI from "./ui"
