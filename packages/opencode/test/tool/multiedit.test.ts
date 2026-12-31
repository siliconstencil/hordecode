import { afterEach, describe, expect } from "bun:test"
import path from "path"
import fs from "fs/promises"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Cause, Effect, Exit } from "effect"
import { LSP } from "@/lsp/lsp"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { Format } from "../../src/format"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Truncate } from "@/tool/truncate"
import { Agent } from "../../src/agent/agent"
import { MultiEditTool } from "../../src/tool/multiedit"
import { ReadLedger } from "../../src/tool/read-ledger"
import { SessionID, MessageID } from "../../src/session/schema"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"
import * as Tool from "../../src/tool/tool"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

const ctx = {
  sessionID: SessionID.make("ses_test-multiedit"),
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

const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([LSP.node, FSUtil.node, Format.node, EventV2Bridge.node, Truncate.node, Agent.node, EffectFlock.node]),
  ),
)

const run = Effect.fn("MultiEditTest.run")(function* (
  args: Tool.InferParameters<typeof MultiEditTool>,
  next: Tool.Context = ctx,
) {
  const info = yield* MultiEditTool
  const tool = yield* info.init()
  return yield* tool.execute(args, next)
})

const fail = Effect.fn("MultiEditTest.fail")(function* (args: Tool.InferParameters<typeof MultiEditTool>) {
  const exit = yield* run(args).pipe(Effect.exit)
  if (Exit.isFailure(exit)) {
    const err = Cause.squash(exit.cause)
    return err instanceof Error ? err : new Error(String(err))
  }
  throw new Error("expected multiedit to fail")
})

describe("tool.multiedit read guard", () => {
  it.instance("refuses a file never read in the conversation", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const file = path.join(test.directory, "unread.txt")
      yield* Effect.promise(() => fs.writeFile(file, "alpha\nbeta\n"))
      const err = yield* fail({
        filePath: file,
        edits: [{ oldString: "alpha", newString: "ALPHA" }],
      })
      expect(err.message).toContain(`multiedit: ${file} has not been read in this conversation`)
      expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("alpha\nbeta\n")
    }),
  )

  it.instance("resolves a relative path against the session directory after change_directory", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const sub = path.join(test.directory, "sub")
      yield* Effect.promise(() => fs.mkdir(sub))
      for (const dir of [test.directory, sub]) yield* Effect.promise(() => fs.writeFile(path.join(dir, "a.txt"), "alpha\n"))
      for (const dir of [test.directory, sub])
        ReadLedger.note({ sessionID: ctx.sessionID, tool: "read", args: { filePath: path.join(dir, "a.txt") } })
      SessionCwd.set(ctx.sessionID, sub)
      yield* run({ filePath: "a.txt", edits: [{ oldString: "alpha", newString: "ALPHA" }] })
      expect(yield* Effect.promise(() => fs.readFile(path.join(sub, "a.txt"), "utf8"))).toBe("ALPHA\n")
      expect(yield* Effect.promise(() => fs.readFile(path.join(test.directory, "a.txt"), "utf8"))).toBe("alpha\n")
    }).pipe(Effect.ensuring(Effect.sync(() => SessionCwd.clear(ctx.sessionID)))),
  )

  it.instance("applies edits after a read and after hashline_read", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const file = path.join(test.directory, "read.txt")
      yield* Effect.promise(() => fs.writeFile(file, "alpha\nbeta\n"))
      ReadLedger.note({ sessionID: ctx.sessionID, tool: "read", args: { filePath: file } })
      const result = yield* run({
        filePath: file,
        edits: [
          { oldString: "alpha", newString: "ALPHA" },
          { oldString: "beta", newString: "BETA" },
        ],
      })
      expect(result.output).toContain("Applied 2 replacement(s)")
      expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("ALPHA\nBETA\n")

      const other = path.join(test.directory, "hashline.txt")
      yield* Effect.promise(() => fs.writeFile(other, "alpha\n"))
      ReadLedger.note({ sessionID: ctx.sessionID, tool: "hashline_read", args: { filePath: other } })
      yield* run({ filePath: other, edits: [{ oldString: "alpha", newString: "ALPHA" }] })
      expect(yield* Effect.promise(() => fs.readFile(other, "utf8"))).toBe("ALPHA\n")
    }),
  )

  it.instance("refuses a file changed on disk since the read", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const file = path.join(test.directory, "changed.txt")
      yield* Effect.promise(() => fs.writeFile(file, "alpha\n"))
      ReadLedger.note({ sessionID: ctx.sessionID, tool: "read", args: { filePath: file } })
      yield* Effect.promise(() => fs.writeFile(file, "changed\n"))
      const err = yield* fail({ filePath: file, edits: [{ oldString: "changed", newString: "CHANGED" }] })
      expect(err.message).toContain("changed on disk since it was last read or written in this session")
      expect(yield* Effect.promise(() => fs.readFile(file, "utf8"))).toBe("changed\n")
    }),
  )

  it.instance("still reports a missing file as not found after a read attempt", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const file = path.join(test.directory, "notes.txt")
      ReadLedger.note({ sessionID: ctx.sessionID, tool: "read", args: { filePath: file } })
      const err = yield* fail({ filePath: file, edits: [{ oldString: "a", newString: "b" }] })
      expect(err.message).toBe(`File ${file} not found`)
    }),
  )
})
