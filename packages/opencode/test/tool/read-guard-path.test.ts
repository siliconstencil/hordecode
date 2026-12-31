import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { ReadLedger } from "../../src/tool/read-ledger"
import { assertFileRead } from "../../src/tool/read-state"

// Field evidence: the edit read-guard rejected 909 edits in 30 days. The four
// largest classes are all a read and an edit that name the same file with two
// spellings the guard cannot line up: a symlinked path vs its target, a path
// with `.`/`..` segments vs the clean one, a relative path vs the absolute one.
// Same file, two keys, so the ledger misses and the guard reports either
// "changed on disk" (an older key is stale) or "has not been read".

let dir: string
let file: string
const sid = "ses_guard_path_test"
const ctx = (messages: unknown[] = []) => ({ sessionID: sid, messages }) as never

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "read-guard-path-")))
  file = path.join(dir, "a.txt")
  writeFileSync(file, "one\n")
  ReadLedger.clear(sid)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const read = (filePath: string, extra: Record<string, unknown> = {}) =>
  ReadLedger.note({ sessionID: sid, tool: "read", args: { filePath, ...extra }, cwd: dir })

describe("read guard path identity", () => {
  test("a read through a symlinked directory allows an edit through the real path", () => {
    const link = path.join(dir, "link")
    symlinkSync(dir, link)
    read(path.join(link, "a.txt"))
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("an older record under the real path does not turn a fresh symlinked read into changed on disk", () => {
    const link = path.join(dir, "link")
    symlinkSync(dir, link)
    read(file)
    writeFileSync(file, "one\ntwo\n")
    read(path.join(link, "a.txt"))
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("a read with dot segments allows an edit with the clean absolute path", () => {
    mkdirSync(path.join(dir, "sub"))
    read(`${dir}/sub/.././a.txt`)
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("a read with a duplicated separator allows an edit with the clean absolute path", () => {
    read(`${dir}//a.txt`)
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("a relative read anchored at the session cwd matches the absolute edit", () => {
    read("a.txt")
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("a partial read records the whole file", () => {
    read(file, { offset: 1, limit: 1 })
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("a read before compaction stays valid after the read part is gone", () => {
    read(file)
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("hashline_read satisfies the edit gate", () => {
    ReadLedger.note({ sessionID: sid, tool: "hashline_read", args: { filePath: file } })
    expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
  })

  test("the conversation fallback matches a symlinked read path", () => {
    const link = path.join(dir, "link")
    symlinkSync(dir, link)
    const messages = [
      {
        parts: [
          {
            type: "tool",
            tool: "read",
            state: { status: "completed", input: { filePath: path.join(link, "a.txt") } },
          },
        ],
      },
    ]
    expect(() => assertFileRead(ctx(messages), file, "edit", dir)).not.toThrow()
  })

  test("a read recorded through ~ matches an edit with the absolute path", () => {
    const home = process.env.HOME
    process.env.HOME = dir
    try {
      ReadLedger.note({ sessionID: sid, tool: "read", args: { filePath: "~/a.txt" } })
      expect(() => assertFileRead(ctx([]), file, "edit", dir)).not.toThrow()
    } finally {
      process.env.HOME = home
    }
  })
})
