import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Cause, Effect, Exit } from "effect"
import { Global } from "@opencode-ai/core/global"
import { projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
import { InstanceState } from "@/effect/instance-state"
import { ReadLedger } from "@/tool/read-ledger"
import path from "path"
import fs from "fs/promises"
import { WriteTool } from "../../src/tool/write"
import { LSP } from "@/lsp/lsp"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Format } from "../../src/format"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { Agent } from "../../src/agent/agent"
import { SessionID, MessageID } from "../../src/session/schema"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const ctx = {
  sessionID: SessionID.make("ses_test-write-session"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

afterEach(async () => {
  ReadLedger.clear(ctx.sessionID)
  await disposeAllInstances()
})

// Memory lock deps
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      LSP.node,
      FSUtil.node,
      EffectFlock.node,
      EventV2Bridge.node,
      Format.node,
      CrossSpawnSpawner.node,
      Truncate.node,
      Agent.node,
    ]),
  ),
)

const init = Effect.fn("WriteToolTest.init")(function* () {
  const info = yield* WriteTool
  return yield* info.init()
})

const run = Effect.fn("WriteToolTest.run")(function* (
  args: Tool.InferParameters<typeof WriteTool>,
  next: Tool.Context = ctx,
) {
  const tool = yield* init()
  return yield* tool.execute(args, next)
})

const markRead = (filePath: string, context: Tool.Context = ctx) =>
  ReadLedger.note({ sessionID: context.sessionID, tool: "read", args: { filePath } })

describe("tool.write", () => {
  describe("new file creation", () => {
    it.instance("writes content to new file", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "newfile.txt")
        const result = yield* run({ filePath: filepath, content: "Hello, World!" })

        expect(result.output).toContain("Wrote file successfully")
        expect(result.metadata.exists).toBe(false)

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("Hello, World!")
      }),
    )

    it.instance("creates parent directories if needed", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "nested", "deep", "file.txt")
        yield* run({ filePath: filepath, content: "nested content" })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("nested content")
      }),
    )

    it.instance("handles relative paths by resolving to instance directory", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        yield* run({ filePath: "relative.txt", content: "relative content" })

        const content = yield* Effect.promise(() => fs.readFile(path.join(test.directory, "relative.txt"), "utf-8"))
        expect(content).toBe("relative content")
      }),
    )
  })

  describe("existing file overwrite", () => {
    it.instance("overwrites existing file content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "existing.txt")
        yield* Effect.promise(() => fs.writeFile(filepath, "old content", "utf-8"))
        markRead(filepath)
        const result = yield* run({ filePath: filepath, content: "new content" })

        expect(result.output).toContain("Wrote file successfully")
        expect(result.metadata.exists).toBe(true)

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("new content")
      }),
    )

    it.instance("preserves BOM when overwriting existing files", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "existing.cs")
        const bom = String.fromCharCode(0xfeff)
        yield* Effect.promise(() => fs.writeFile(filepath, `${bom}using System;\n`, "utf-8"))
        markRead(filepath)

        yield* run({ filePath: filepath, content: "using Up;\n" })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content.charCodeAt(0)).toBe(0xfeff)
        expect(content.slice(1)).toBe("using Up;\n")
      }),
    )

    it.instance(
      "restores BOM after formatter strips it",
      () =>
        Effect.gen(function* () {
          const test = yield* TestInstance
          const filepath = path.join(test.directory, "formatted.cs")
          const bom = String.fromCharCode(0xfeff)
          yield* Effect.promise(() => fs.writeFile(filepath, `${bom}using System;\n`, "utf-8"))
          markRead(filepath)

          yield* run({ filePath: filepath, content: "using Up;\n" })

          const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
          expect(content.charCodeAt(0)).toBe(0xfeff)
          expect(content.slice(1)).toBe("using Up;\n")
        }),
      {
        config: {
          formatter: {
            stripbom: {
              extensions: [".cs"],
              command: [
                "node",
                "-e",
                "const fs = require('fs'); const file = process.argv[1]; let text = fs.readFileSync(file, 'utf8'); if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); fs.writeFileSync(file, text, 'utf8')",
                "$FILE",
              ],
            },
          },
        },
      },
    )

    it.instance("returns diff in metadata for existing files", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "file.txt")
        yield* Effect.promise(() => fs.writeFile(filepath, "old", "utf-8"))
        markRead(filepath)
        const result = yield* run({ filePath: filepath, content: "new" })

        expect(result.metadata).toHaveProperty("filepath", filepath)
        expect(result.metadata).toHaveProperty("exists", true)
      }),
    )
  })

  describe("file permissions", () => {
    it.instance("sets file permissions when writing sensitive data", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "sensitive.json")
        yield* run({ filePath: filepath, content: JSON.stringify({ secret: "data" }) })

        if (process.platform !== "win32") {
          const stats = yield* Effect.promise(() => fs.stat(filepath))
          expect(stats.mode & 0o777).toBe(0o644)
        }
      }),
    )
  })

  describe("content types", () => {
    it.instance("writes JSON content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "data.json")
        const data = { key: "value", nested: { array: [1, 2, 3] } }
        yield* run({ filePath: filepath, content: JSON.stringify(data, null, 2) })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(JSON.parse(content)).toEqual(data)
      }),
    )

    it.instance("writes binary-safe content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "binary.bin")
        const content = "Hello\x00World\x01\x02\x03"
        yield* run({ filePath: filepath, content })

        const buf = yield* Effect.promise(() => fs.readFile(filepath))
        expect(buf.toString()).toBe(content)
      }),
    )

    it.instance("writes empty content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "empty.txt")
        yield* run({ filePath: filepath, content: "" })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe("")

        const stats = yield* Effect.promise(() => fs.stat(filepath))
        expect(stats.size).toBe(0)
      }),
    )

    it.instance("writes multi-line content", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "multiline.txt")
        const lines = ["Line 1", "Line 2", "Line 3", ""].join("\n")
        yield* run({ filePath: filepath, content: lines })

        const content = yield* Effect.promise(() => fs.readFile(filepath, "utf-8"))
        expect(content).toBe(lines)
      }),
    )

    it.instance("handles different line endings", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "crlf.txt")
        const content = "Line 1\r\nLine 2\r\nLine 3"
        yield* run({ filePath: filepath, content })

        const buf = yield* Effect.promise(() => fs.readFile(filepath))
        expect(buf.toString()).toBe(content)
      }),
    )

    it.instance("keeps CRLF when the existing file uses only CRLF and the new text has no CR", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "existing-crlf.txt")
        yield* Effect.promise(() => fs.writeFile(filepath, "one\r\ntwo\r\n"))
        markRead(filepath)
        yield* run({ filePath: filepath, content: "three\nfour\n" })
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf8"))).toBe("three\r\nfour\r\n")
      }),
    )

    it.instance("leaves mixed line endings as given", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "mixed.txt")
        yield* Effect.promise(() => fs.writeFile(filepath, "one\r\ntwo\n"))
        markRead(filepath)
        yield* run({ filePath: filepath, content: "three\nfour\n" })
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf8"))).toBe("three\nfour\n")
      }),
    )

    it.instance("keeps LF on an LF file", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "existing-lf.txt")
        yield* Effect.promise(() => fs.writeFile(filepath, "one\ntwo\n"))
        markRead(filepath)
        yield* run({ filePath: filepath, content: "three\nfour\n" })
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf8"))).toBe("three\nfour\n")
      }),
    )

    it.instance("does not double CR when the content brings its own CRLF", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "own-crlf.txt")
        yield* Effect.promise(() => fs.writeFile(filepath, "one\r\ntwo\r\n"))
        markRead(filepath)
        yield* run({ filePath: filepath, content: "three\r\nfour\r\n" })
        expect(yield* Effect.promise(() => fs.readFile(filepath, "utf8"))).toBe("three\r\nfour\r\n")
      }),
    )
  })

  describe("error handling", () => {
    it.instance("throws error when OS denies write access", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const readonlyPath = path.join(test.directory, "readonly.txt")
        yield* Effect.promise(() => fs.writeFile(readonlyPath, "test", "utf-8"))
        yield* Effect.promise(() => fs.chmod(readonlyPath, 0o444))
        markRead(readonlyPath)
        const exit = yield* run({ filePath: readonlyPath, content: "new content" }).pipe(Effect.exit)
        expect(exit._tag).toBe("Failure")
      }),
    )
  })

  describe("title generation", () => {
    it.instance("returns relative path as title", () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const filepath = path.join(test.directory, "src", "components", "Button.tsx")
        yield* Effect.promise(() => fs.mkdir(path.dirname(filepath), { recursive: true }))

        const result = yield* run({ filePath: filepath, content: "export const Button = () => {}" })
        expect(result.title).toEndWith(path.join("src", "components", "Button.tsx"))
      }),
    )
  })
})

// A write that replaces an existing file under the memory root must
// rest on a current read, like edit. In real use over 30 days: 9 MEMORY.md
// writes overwrote another session's change made after the writer's last read,
// and 3 replaced an existing MEMORY.md never read in that session.
describe("tool.write memory read guard", () => {
  const memCtx = (id: string): Tool.Context => ({ ...ctx, sessionID: SessionID.make(id) })
  const memFile = Effect.fn("WriteToolTest.memFile")(function* (name: string) {
    const ins = yield* InstanceState.context
    const key = projectMemoryKey({ projectID: ins.project.id, directory: ins.directory })
    const dir = path.join(Global.Path.memory, "projects", key)
    yield* Effect.promise(() => fs.mkdir(dir, { recursive: true }))
    return path.join(dir, name)
  })

  it.instance(
    "refuses to replace an existing memory file the session never read",
    () =>
      Effect.gen(function* () {
        const file = yield* memFile("MEMORY.md")
        yield* Effect.promise(() => fs.writeFile(file, "# Memory\n- kept fact\n"))
        const exit = yield* Effect.exit(run({ filePath: file, content: "# Memory\n" }, memCtx("ses_memwrite_blind")))
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) expect(Cause.pretty(exit.cause)).toMatch(/has not been read/)
        expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toBe("# Memory\n- kept fact\n")
      }),
    { git: true },
  )

  it.instance(
    "refuses to overwrite a change another session made after this session's read",
    () =>
      Effect.gen(function* () {
        const file = yield* memFile("MEMORY.md")
        const sid = "ses_memwrite_stale"
        yield* Effect.promise(() => fs.writeFile(file, "# Memory\n"))
        ReadLedger.note({ sessionID: sid, tool: "read", args: { filePath: file } })
        yield* Effect.promise(() => fs.writeFile(file, "# Memory\n- other session fact\n"))
        const exit = yield* Effect.exit(run({ filePath: file, content: "# Memory\n- mine\n" }, memCtx(sid)))
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) expect(Cause.pretty(exit.cause)).toMatch(/changed on disk/)
        expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toContain("other session fact")
      }),
    { git: true },
  )

  it.instance(
    "allows read then write then write in one session",
    () =>
      Effect.gen(function* () {
        const file = yield* memFile("MEMORY.md")
        const sid = "ses_memwrite_ok"
        yield* Effect.promise(() => fs.writeFile(file, "# Memory\n"))
        ReadLedger.note({ sessionID: sid, tool: "read", args: { filePath: file } })
        yield* run({ filePath: file, content: "# Memory\n- one\n" }, memCtx(sid))
        // The session tool wrapper notes every finished write (session/tools.ts).
        ReadLedger.note({ sessionID: sid, tool: "write", args: { filePath: file } })
        yield* run({ filePath: file, content: "# Memory\n- one\n- two\n" }, memCtx(sid))
        expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toBe("# Memory\n- one\n- two\n")
      }),
    { git: true },
  )

  it.instance(
    "creates a new memory topic file without a read",
    () =>
      Effect.gen(function* () {
        const file = yield* memFile("MEMORY-topic.md")
        yield* run({ filePath: file, content: "# Topic\n" }, memCtx("ses_memwrite_new"))
        expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toBe("# Topic\n")
      }),
    { git: true },
  )

  it.instance("guards existing files outside the memory root too", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const file = path.join(test.directory, "plain.txt")
      yield* Effect.promise(() => fs.writeFile(file, "old"))
      const context = memCtx("ses_memwrite_plain")
      const exit = yield* run({ filePath: file, content: "new" }, context).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && String(Cause.squash(exit.cause))).toContain("has not been read in this conversation")
      expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toBe("old")
      markRead(file, context)
      yield* run({ filePath: file, content: "new" }, context)
      expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toBe("new")
    }),
  )

  it.instance("allows an empty existing file without a read", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const file = path.join(test.directory, "empty-existing.txt")
      yield* Effect.promise(() => fs.writeFile(file, ""))
      yield* run({ filePath: file, content: "new" }, memCtx("ses_write_empty"))
      expect(yield* Effect.promise(() => fs.readFile(file, "utf-8"))).toBe("new")
    }),
  )

  it.instance("refuses to replace a file that is not valid UTF-8", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const file = path.join(test.directory, "legacy.txt")
      const original = Buffer.from([0x68, 0x69, 0x20, 0xfe, 0xf0, 0x0a]) // Windows-1254
      yield* Effect.promise(() => fs.writeFile(file, original))
      markRead(file)
      const exit = yield* run({ filePath: file, content: "hi \uFFFD\uFFFD!\n" }).pipe(Effect.exit)
      expect(Exit.isFailure(exit) && String(Cause.squash(exit.cause))).toContain("not valid UTF-8")
      expect(yield* Effect.promise(() => fs.readFile(file))).toEqual(original)
    }),
  )
})
