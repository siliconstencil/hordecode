import { afterEach, describe, expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Effect, Layer, Option } from "effect"
import path from "path"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Config } from "@/config/config"
import { Agent } from "../../src/agent/agent"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Instruction } from "../../src/session/instruction"
import { LSP } from "@/lsp/lsp"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { ReadTool } from "../../src/tool/read"
import { Truncate } from "@/tool/truncate"
import { Tool } from "@/tool/tool"
import { assertFileRead } from "../../src/tool/read-state"
import { Provider } from "../../src/provider/provider"
import { ProviderTest } from "../fake/provider"
import { SessionID, MessageID } from "../../src/session/schema"
import { disposeAllInstances, provideInstance, testInstanceStoreLayer, tmpdirScoped } from "../fixture/fixture"
import { TestConfig } from "../fixture/config"
import { testEffect } from "../lib/effect"

afterEach(async () => {
  await disposeAllInstances()
})

const ctx = {
  sessionID: SessionID.make("ses_test"),
  messageID: MessageID.make("msg_test"),
  callID: "",
  agent: "build",
  abort: AbortSignal.any([]),
  messages: [] as unknown[],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const nodes = [Agent.node, FSUtil.node, CrossSpawnSpawner.node, Instruction.node, LSP.node, Ripgrep.node, Truncate.node]

const it = testEffect(
  Layer.mergeAll(AppNodeBuilder.build(LayerNode.group(nodes)), ProviderTest.fake().layer, testInstanceStoreLayer),
)

const configuredIt = (cfg: ConfigV1.Info) =>
  testEffect(
    Layer.mergeAll(
      AppNodeBuilder.build(LayerNode.group([...nodes, Config.node]), [
        [Config.node, TestConfig.layer({ get: () => Effect.succeed(cfg) })],
      ]),
      ProviderTest.fake().layer,
      testInstanceStoreLayer,
    ),
  )

const run = Effect.fn("ReadReuseTest.run")(function* (args: { filePath: string; offset?: number; limit?: number }, next: Tool.Context) {
  const info = yield* ReadTool
  const tool = yield* info.init()
  return yield* tool.execute(args, next)
})

const read = Effect.fn("ReadReuseTest.read")(function* (
  dir: string,
  args: { filePath: string; offset?: number; limit?: number },
  next: Tool.Context = ctx as never,
) {
  return yield* provideInstance(dir)(run(args, next))
})

const put = Effect.fn("ReadReuseTest.put")(function* (file: string, content: string) {
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(file, content)
})

const partOf = (result: { output: string; metadata: unknown }, input: Record<string, unknown>, id = "prt_read_1") => ({
  id,
  type: "tool" as const,
  tool: "read",
  state: {
    status: "completed" as const,
    input,
    output: result.output,
    metadata: result.metadata,
    time: { start: 1, end: 2 },
  },
})

const messageOf = (part: unknown, sessionID: string = ctx.sessionID, summary = false) => ({
  info: { id: "msg_read_1", sessionID, role: summary ? ("assistant" as const) : ("assistant" as const), summary },
  parts: [part],
})

describe("read reuse", () => {
  it.live("reuses an unchanged file read in the same session", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\ntwo\n")

      let asked = 0
      const ask = () =>
        Effect.sync(() => {
          asked++
        })

      const first = yield* read(dir, { filePath: file }, { ...(ctx as object), ask } as never)
      const second = yield* read(
        dir,
        { filePath: file },
        { ...(ctx as object), ask, messages: [messageOf(partOf(first, { filePath: file }))] } as never,
      )

      expect(first.output).toContain("1: one")
      expect(second.output).toContain("File unchanged since the read at prt_read_1")
      expect(second.output).not.toContain("<content>")
      expect((second.metadata as { reuse?: { from?: string } }).reuse?.from).toBe("prt_read_1")
      expect(asked).toBe(2)
    }),
  )

  it.live("reads in full when the file changed on disk", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\n")
      const first = yield* read(dir, { filePath: file })

      yield* put(file, "two\n")
      const fs = yield* FSUtil.Service
      const info = yield* fs.stat(file)
      const mtime = Option.getOrElse(info.mtime, () => new Date())
      yield* fs.utimes(file, Option.getOrElse(info.atime, () => mtime), new Date(mtime.getTime() + 2000))

      const second = yield* read(
        dir,
        { filePath: file },
        { ...(ctx as object), messages: [messageOf(partOf(first, { filePath: file }))] } as never,
      )

      expect(second.output).toContain("1: two")
      expect(second.output).not.toContain("File unchanged")
    }),
  )

  it.live("reads in full when the file size changed", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\n")
      const first = yield* read(dir, { filePath: file })
      yield* put(file, "one\ntwo\n")

      const second = yield* read(
        dir,
        { filePath: file },
        { ...(ctx as object), messages: [messageOf(partOf(first, { filePath: file }))] } as never,
      )

      expect(second.output).toContain("2: two")
      expect(second.output).not.toContain("File unchanged")
    }),
  )

  it.live("reads in full for a different offset or limit", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\ntwo\nthree\n")
      const first = yield* read(dir, { filePath: file, offset: 1, limit: 2 })
      const messages = [messageOf(partOf(first, { filePath: file, offset: 1, limit: 2 }))]

      const otherOffset = yield* read(dir, { filePath: file, offset: 2, limit: 2 }, { ...(ctx as object), messages } as never)
      const otherLimit = yield* read(dir, { filePath: file, offset: 1, limit: 3 }, { ...(ctx as object), messages } as never)

      expect(otherOffset.output).toContain("2: two")
      expect(otherOffset.output).not.toContain("File unchanged")
      expect(otherLimit.output).toContain("3: three")
      expect(otherLimit.output).not.toContain("File unchanged")
    }),
  )

  it.live("reads in full when the earlier output was pruned", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\n")
      const first = yield* read(dir, { filePath: file })
      const part = partOf(first, { filePath: file }) as { state: { time: Record<string, number> } }
      part.state.time.compacted = Date.now()

      const second = yield* read(
        dir,
        { filePath: file },
        { ...(ctx as object), messages: [messageOf(part)] } as never,
      )

      expect(second.output).toContain("1: one")
      expect(second.output).not.toContain("File unchanged")
    }),
  )

  it.live("reads in full after a compaction boundary", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\n")
      const first = yield* read(dir, { filePath: file })
      const messages = [messageOf(partOf(first, { filePath: file })), messageOf({ id: "prt_sum" }, ctx.sessionID, true)]

      const second = yield* read(dir, { filePath: file }, { ...(ctx as object), messages } as never)

      expect(second.output).toContain("1: one")
      expect(second.output).not.toContain("File unchanged")
    }),
  )

  it.live("does not reuse a read from another session or a child session", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\n")
      const first = yield* read(dir, { filePath: file })

      const other = yield* read(
        dir,
        { filePath: file },
        { ...(ctx as object), messages: [messageOf(partOf(first, { filePath: file }), "ses_other")] } as never,
      )
      const child = yield* read(
        dir,
        { filePath: file },
        { ...(ctx as object), messages: [messageOf(partOf(first, { filePath: file }), "ses_child")] } as never,
      )

      expect(other.output).not.toContain("File unchanged")
      expect(child.output).not.toContain("File unchanged")
    }),
  )

  it.live("satisfies the edit read gate after a reuse hit", () =>
    Effect.gen(function* () {
      const dir = yield* tmpdirScoped()
      const file = path.join(dir, "note.txt")
      yield* put(file, "one\n")
      const first = yield* read(dir, { filePath: file })
      const hitPart = partOf(first, { filePath: file })
      const messages = [messageOf(hitPart)]

      const second = yield* read(dir, { filePath: file }, { ...(ctx as object), messages } as never)
      expect(second.output).toContain("File unchanged")

      expect(() => assertFileRead({ sessionID: ctx.sessionID, messages } as never, file, "edit")).not.toThrow()
    }),
  )

  describe("with config", () => {
    configuredIt({ tool: { read: { reuse: false } } }).live("reads in full when reuse is disabled", () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const file = path.join(dir, "note.txt")
        yield* put(file, "one\n")
        const first = yield* read(dir, { filePath: file })

        const second = yield* read(
          dir,
          { filePath: file },
          { ...(ctx as object), messages: [messageOf(partOf(first, { filePath: file }))] } as never,
        )

        expect(second.output).toContain("1: one")
        expect(second.output).not.toContain("File unchanged")
      }),
    )

    configuredIt({ tool: { read: {} } }).live("reuses by default when the setting is absent", () =>
      Effect.gen(function* () {
        const dir = yield* tmpdirScoped()
        const file = path.join(dir, "note.txt")
        yield* put(file, "one\n")
        const first = yield* read(dir, { filePath: file })

        const second = yield* read(
          dir,
          { filePath: file },
          { ...(ctx as object), messages: [messageOf(partOf(first, { filePath: file }))] } as never,
        )

        expect(second.output).toContain("File unchanged")
      }),
    )
  })
})
