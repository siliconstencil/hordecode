import { isUtf8 } from "node:buffer"
import { Effect } from "effect"
import { FSUtil } from "@opencode-ai/core/fs-util"

const BOM_CODE = 0xfeff
const BOM = String.fromCharCode(BOM_CODE)

export function split(text: string) {
  if (text.charCodeAt(0) !== BOM_CODE) return { bom: false, text }
  return { bom: true, text: text.slice(1) }
}

export function join(text: string, bom: boolean) {
  const stripped = split(text).text
  if (!bom) return stripped
  return BOM + stripped
}

export const readFile = Effect.fn("Bom.readFile")(function* (fs: FSUtil.Interface, filePath: string) {
  return split(new TextDecoder("utf-8", { ignoreBOM: true }).decode(yield* fs.readFile(filePath)))
})

export const NOT_UTF8_READ_NOTE =
  "(This file is not valid UTF-8, for example Windows-1254 or Latin-1: the bytes shown as \uFFFD are other characters on disk. The edit and write tools refuse it so that nothing is lost; convert it to UTF-8 first or change it with a tool that keeps its bytes.)"

export const INVALID_UTF8_MESSAGE =
  "file is not valid UTF-8. It was left unchanged because rewriting it as text would replace every byte that is not UTF-8 with U+FFFD; change it with a tool that preserves its bytes, or convert it to UTF-8 first"

// opencode 2.5.0 packages/core/src/file-mutation.ts readEditableText
export const readText = Effect.fn("Bom.readText")(function* (fs: FSUtil.Interface, filePath: string) {
  const bytes = yield* fs.readFile(filePath)
  if (!isUtf8(bytes)) return yield* Effect.fail(new Error(INVALID_UTF8_MESSAGE))
  return split(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
})

export const syncFile = Effect.fn("Bom.syncFile")(function* (fs: FSUtil.Interface, filePath: string, bom: boolean) {
  // A formatter that left other bytes than UTF-8 behind: rewriting them as text would lose them.
  const bytes = yield* fs.readFile(filePath)
  const current = split(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes))
  if (!isUtf8(bytes)) return current.text
  if (current.bom === bom) return current.text
  yield* fs.writeWithDirs(filePath, join(current.text, bom))
  return current.text
})
