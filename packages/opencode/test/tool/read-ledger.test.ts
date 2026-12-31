import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { Effect, Layer } from "effect"
import { layerFromPath } from "@opencode-ai/core/database/database"
import { ReadLedger } from "../../src/tool/read-ledger"
import { assertFileRead } from "../../src/tool/read-state"

let dir: string
let file: string
const sid = "ses_ledger_test"
const ctx = (messages: unknown[] = []) => ({ sessionID: sid, messages }) as never

// The fallback asks the database for older read parts, so its tables must exist when this file runs alone.
beforeAll(() =>
  Effect.runPromise(Effect.scoped(Layer.build(layerFromPath(process.env.OPENCODE_DB!))).pipe(Effect.asVoid)),
)

beforeEach(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "read-ledger-")))
  file = path.join(dir, "a.txt")
  writeFileSync(file, "one\n")
  ReadLedger.clear(sid)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const recordRead = () => ReadLedger.note({ sessionID: sid, tool: "read", args: { filePath: file } })

describe("read ledger", () => {
  test("a read recorded in the ledger satisfies the edit gate without any message history", () => {
    recordRead()
    expect(() => assertFileRead(ctx([]), file, "edit")).not.toThrow()
  })

  test("a write is recorded, so write-then-edit is allowed", () => {
    ReadLedger.note({ sessionID: sid, tool: "write", args: { filePath: file, content: "one\n" } })
    expect(() => assertFileRead(ctx([]), file, "edit")).not.toThrow()
  })

  test("an edit refreshes the record, so consecutive edits are allowed", () => {
    recordRead()
    writeFileSync(file, "one\ntwo\n")
    ReadLedger.note({ sessionID: sid, tool: "edit", args: { filePath: file, oldString: "one", newString: "one" } })
    expect(() => assertFileRead(ctx([]), file, "edit")).not.toThrow()
  })

  test("a file changed on disk since the read is refused with an accurate message", () => {
    recordRead()
    writeFileSync(file, "changed elsewhere\n")
    expect(() => assertFileRead(ctx([]), file, "edit")).toThrow("changed on disk since it was last read or written")
  })

  test("a changed mtime alone is enough to refuse", () => {
    recordRead()
    utimesSync(file, new Date(Date.now() + 60_000), new Date(Date.now() + 60_000))
    expect(() => assertFileRead(ctx([]), file, "edit")).toThrow("changed on disk")
  })

  test("a changed file still blocks even when an old read call is in the conversation", () => {
    recordRead()
    writeFileSync(file, "changed elsewhere\n")
    const messages = [{ parts: [{ type: "tool", tool: "read", state: { status: "completed", input: { filePath: file } } }] }]
    expect(() => assertFileRead(ctx(messages), file, "edit")).toThrow("changed on disk")
  })

  test("a file never recorded falls back to the conversation scan and keeps the original message", () => {
    expect(() => assertFileRead(ctx([]), file, "edit")).toThrow("has not been read in this conversation")
    const messages = [{ parts: [{ type: "tool", tool: "read", state: { status: "completed", input: { filePath: file } } }] }]
    expect(() => assertFileRead(ctx(messages), file, "edit")).not.toThrow()
  })

  test("ledgers are per session", () => {
    recordRead()
    expect(() => assertFileRead({ sessionID: "ses_other", messages: [] } as never, file, "edit")).toThrow(
      "has not been read",
    )
  })

  test("other tools and unreadable paths record nothing", () => {
    ReadLedger.note({ sessionID: sid, tool: "grep", args: { filePath: file } })
    ReadLedger.note({ sessionID: sid, tool: "read", args: { filePath: path.join(dir, "missing.txt") } })
    ReadLedger.note({ sessionID: sid, tool: "read", args: undefined })
    expect(ReadLedger.check(sid, file)).toBe("unknown")
    expect(ReadLedger.check(sid, path.join(dir, "missing.txt"))).toBe("unknown")
  })

  test("a file deleted after the read is left to the tool's own not-found error", () => {
    recordRead()
    rmSync(file)
    expect(ReadLedger.check(sid, file)).toBe("current")
  })

  test("a full-context child inherits the parent's reads at the fork point", () => {
    recordRead()
    ReadLedger.fork(sid, "ses_fork_child")
    expect(() => assertFileRead({ sessionID: "ses_fork_child", messages: [] } as never, file, "edit")).not.toThrow()
  })

  test("a fresh-context child keeps its own empty ledger", () => {
    recordRead()
    expect(() => assertFileRead({ sessionID: "ses_fresh_child", messages: [] } as never, file, "edit")).toThrow(
      "has not been read in this conversation",
    )
  })

  test("a file changed after the parent read is still stale for the inherited child", () => {
    recordRead()
    writeFileSync(file, "changed elsewhere\n")
    ReadLedger.fork(sid, "ses_fork_child")
    expect(() => assertFileRead({ sessionID: "ses_fork_child", messages: [] } as never, file, "edit")).toThrow(
      "changed on disk",
    )
  })

  test("apply_patch records update, add and move paths from patchText and result metadata", () => {
    const updated = path.join(dir, "updated.txt")
    const added = path.join(dir, "added.txt")
    const movedFrom = path.join(dir, "old.txt")
    const movedTo = path.join(dir, "new.txt")
    writeFileSync(updated, "one\n")
    writeFileSync(added, "two\n")
    writeFileSync(movedTo, "three\n")
    ReadLedger.note({
      sessionID: sid,
      tool: "apply_patch",
      args: {
        patchText: [
          "*** Begin Patch",
          `*** Update File: ${updated}`,
          "@@",
          "-one",
          "+ONE",
          `*** Add File: ${added}`,
          "+two",
          `*** Update File: ${movedFrom}`,
          `*** Move to: ${movedTo}`,
          "@@",
          "-old",
          "+three",
          "*** End Patch",
        ].join("\n"),
      },
    })
    for (const target of [updated, added, movedTo]) {
      expect(() => assertFileRead(ctx([]), target, "edit")).not.toThrow()
    }

    ReadLedger.clear(sid)
    const resultFile = path.join(dir, "result-moved.txt")
    writeFileSync(resultFile, "four\n")
    ReadLedger.note({
      sessionID: sid,
      tool: "apply_patch",
      args: { patchText: "*** Begin Patch\n*** Update File: nowhere.txt\n*** Move to: elsewhere.txt\n*** End Patch" },
      result: { files: [{ filePath: path.join(dir, "nowhere.txt"), movePath: resultFile, type: "move" }] },
    })
    expect(() => assertFileRead(ctx([]), resultFile, "edit")).not.toThrow()
  })

  test("a completed apply_patch part in the conversation satisfies the gate; an error part does not", () => {
    const patchText = `*** Begin Patch\n*** Update File: ${file}\n@@\n-one\n+two\n*** End Patch`
    const part = (status: string) => ({
      parts: [
        {
          type: "tool",
          tool: "apply_patch",
          state: { status, input: { patchText }, time: { start: Date.now() - 5, end: Date.now() } },
        },
      ],
    })
    expect(() => assertFileRead(ctx([part("error")]), file, "edit")).toThrow("has not been read in this conversation")
    expect(() => assertFileRead(ctx([part("completed")]), file, "edit")).not.toThrow()
  })

  test("a file written in the last millisecond of the part is not taken for a later change", () => {
    const end = 1_790_000_000_000
    const part = {
      parts: [
        {
          type: "tool",
          tool: "apply_patch",
          state: {
            status: "completed",
            input: { patchText: `*** Begin Patch\n*** Update File: ${file}\n@@\n-one\n+two\n*** End Patch` },
            time: { start: end - 5, end },
          },
        },
      ],
    }
    utimesSync(file, end / 1000, (end + 0.7) / 1000)
    expect(() => assertFileRead(ctx([part]), file, "edit")).not.toThrow()
    utimesSync(file, end / 1000, (end + 2) / 1000)
    expect(() => assertFileRead(ctx([part]), file, "edit")).toThrow("changed on disk")
  })
})
