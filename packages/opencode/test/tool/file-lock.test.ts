import { afterEach, describe, expect } from "bun:test"
import path from "path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { Cause, Deferred, Effect, Exit, Fiber } from "effect"
import { LSP } from "@/lsp/lsp"
import { Truncate } from "@/tool/truncate"
import { Agent } from "../../src/agent/agent"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Format } from "../../src/format"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { ApplyPatchTool } from "../../src/tool/apply_patch"
import { EditTool } from "../../src/tool/edit"
import { HashlineEditTool } from "../../src/tool/hashline"
import { fileTag } from "../../src/tool/hashline-core"
import { MultiEditTool } from "../../src/tool/multiedit"
import { NotebookEditTool } from "../../src/tool/notebook-edit"
import * as Tool from "../../src/tool/tool"
import { WriteTool } from "../../src/tool/write"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"

// Two agents changing one file through different tools: the second must see the first one's result.
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([
      LSP.node,
      FSUtil.node,
      Format.node,
      EventV2Bridge.node,
      Truncate.node,
      Agent.node,
      EffectFlock.node,
    ]),
  ),
)

afterEach(async () => {
  await disposeAllInstances()
})

function context(filePath: string, ask: () => Effect.Effect<void>): Tool.Context {
  const sessionID = SessionID.make("ses_test-file-lock")
  const messageID = MessageID.make("msg_read")
  return {
    sessionID,
    messageID: MessageID.make("msg_test"),
    callID: "",
    agent: "build",
    abort: AbortSignal.any([]),
    metadata: () => Effect.void,
    ask,
    messages: [
      {
        info: { id: messageID, sessionID, role: "assistant" },
        parts: [
          {
            id: PartID.make("prt_read"),
            messageID,
            sessionID,
            type: "tool",
            tool: "read",
            callID: "call_read",
            state: {
              status: "completed",
              input: { filePath },
              output: "",
              title: "",
              metadata: {},
              time: { start: 0, end: 0 },
            },
          },
        ],
      },
    ] as unknown as Tool.Context["messages"],
  }
}

type Change = { file: string; from: string; to: string }

const tools = {
  edit: Effect.fn(function* (c: Change, ctx: Tool.Context) {
    const tool = yield* (yield* EditTool).init()
    yield* tool.execute({ filePath: c.file, oldString: c.from, newString: c.to }, ctx)
  }),
  multiedit: Effect.fn(function* (c: Change, ctx: Tool.Context) {
    const tool = yield* (yield* MultiEditTool).init()
    yield* tool.execute({ filePath: c.file, edits: [{ oldString: c.from, newString: c.to }] }, ctx)
  }),
  apply_patch: Effect.fn(function* (c: Change, ctx: Tool.Context) {
    const tool = yield* (yield* ApplyPatchTool).init()
    const patchText = `*** Begin Patch\n*** Update File: ${c.file}\n@@\n-${c.from}\n+${c.to}\n*** End Patch`
    yield* tool.execute({ patchText }, ctx)
  }),
  write: Effect.fn(function* (c: Change, ctx: Tool.Context) {
    const tool = yield* (yield* WriteTool).init()
    yield* tool.execute({ filePath: c.file, content: ORIGINAL.replace(c.from, c.to) }, ctx)
  }),
}

// The line number is the one in ORIGINAL; the tag is the text the agent read.
const hashline = Effect.fn(function* (c: Change, ctx: Tool.Context) {
  const tool = yield* (yield* HashlineEditTool).init()
  const start = ORIGINAL.split("\n").indexOf(c.from) + 1
  yield* tool.execute(
    { filePath: c.file, tag: fileTag(ORIGINAL), ops: [{ op: "replace", start, lines: [c.to] }] },
    ctx,
  )
})

const ORIGINAL = "top = 0\nmiddle = keep\nbottom = 0\n"

// Holds `first` in its permission prompt, starts `second`, then lets `first` go on.
const overlap = <A, B>(
  file: string,
  first: (ctx: Tool.Context) => Effect.Effect<A, any, any>,
  second: (ctx: Tool.Context) => Effect.Effect<B, any, any>,
) =>
  Effect.gen(function* () {
    const asked = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()
    const one = yield* first(
      context(file, () => Deferred.succeed(asked, undefined).pipe(Effect.andThen(Deferred.await(release)))),
    ).pipe(Effect.forkScoped)
    yield* Deferred.await(asked)
    const two = yield* second(context(file, () => Effect.void)).pipe(Effect.forkScoped)
    yield* Effect.sleep("150 millis")
    yield* Deferred.succeed(release, undefined)
    yield* Fiber.join(one)
    yield* Fiber.join(two)
  })

describe("file tools share one lock per file", () => {
  for (const first of ["edit", "multiedit", "apply_patch", "write"] as const) {
    for (const second of ["edit", "multiedit", "apply_patch"] as const) {
      it.instance(`${first} then ${second} keeps both changes`, () =>
        Effect.gen(function* () {
          const fs = yield* FSUtil.Service
          const file = path.join((yield* TestInstance).directory, "file.txt")
          yield* fs.writeWithDirs(file, ORIGINAL)
          yield* overlap(
            file,
            (ctx) => tools[first]({ file, from: "top = 0", to: "top = 1" }, ctx),
            (ctx) => tools[second]({ file, from: "bottom = 0", to: "bottom = 2" }, ctx),
          )
          expect(yield* fs.readFileString(file)).toBe("top = 1\nmiddle = keep\nbottom = 2\n")
        }),
      )
    }
  }

  it.instance("a write that comes after an edit is not undone by the edit", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const file = path.join((yield* TestInstance).directory, "file.txt")
      yield* fs.writeWithDirs(file, ORIGINAL)
      yield* overlap(
        file,
        (ctx) => tools.edit({ file, from: "top = 0", to: "top = 1" }, ctx),
        (ctx) => tools.write({ file, from: "middle = keep", to: "middle = new" }, ctx),
      )
      expect(yield* fs.readFileString(file)).toBe("top = 0\nmiddle = new\nbottom = 0\n")
    }),
  )

  it.instance("hashline_edit then edit keeps both changes", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const file = path.join((yield* TestInstance).directory, "file.txt")
      yield* fs.writeWithDirs(file, ORIGINAL)
      yield* overlap(
        file,
        (ctx) => hashline({ file, from: "top = 0", to: "top = 1" }, ctx),
        (ctx) => tools.edit({ file, from: "bottom = 0", to: "bottom = 2" }, ctx),
      )
      expect(yield* fs.readFileString(file)).toBe("top = 1\nmiddle = keep\nbottom = 2\n")
    }),
  )

  it.instance("two notebook edits keep both cells", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const file = path.join((yield* TestInstance).directory, "a.ipynb")
      const cell = (id: string) => ({ id, cell_type: "markdown", metadata: {}, source: ["old"] })
      yield* fs.writeWithDirs(
        file,
        JSON.stringify({ cells: [cell("a"), cell("b")], metadata: {}, nbformat: 4, nbformat_minor: 5 }),
      )
      const tool = yield* (yield* NotebookEditTool).init()
      const run = (id: string) => (ctx: Tool.Context) =>
        tool.execute({ notebook_path: file, cell_id: id, new_source: `new ${id}`, edit_mode: "replace" }, ctx)
      yield* overlap(file, run("a"), run("b"))
      const text = yield* fs.readFileString(file)
      expect(text).toContain("new a")
      expect(text).toContain("new b")
    }),
  )

  it.instance("two patches over the same files in opposite order both finish", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = (yield* TestInstance).directory
      const [a, b] = [path.join(dir, "a.txt"), path.join(dir, "b.txt")]
      yield* fs.writeWithDirs(a, ORIGINAL)
      yield* fs.writeWithDirs(b, ORIGINAL)
      const tool = yield* (yield* ApplyPatchTool).init()
      const patch = (files: string[], from: string, to: string) => (ctx: Tool.Context) =>
        tool.execute(
          {
            patchText: `*** Begin Patch\n${files.map((f) => `*** Update File: ${f}\n@@\n-${from}\n+${to}`).join("\n")}\n*** End Patch`,
          },
          ctx,
        )
      yield* overlap(a, patch([a, b], "top = 0", "top = 1"), patch([b, a], "bottom = 0", "bottom = 2"))
      for (const file of [a, b]) expect(yield* fs.readFileString(file)).toBe("top = 1\nmiddle = keep\nbottom = 2\n")
    }),
  )
})

// A person saves the file in an editor, or another horde writes it, while the permission question is open.
describe("a file changed from outside during the question is not overwritten", () => {
  const THEIRS = "top = 0\nmiddle = theirs\nbottom = 0\n"
  const refused = <A>(run: Effect.Effect<A, any, any>, text: string) =>
    Effect.gen(function* () {
      const exit = yield* run.pipe(Effect.exit)
      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) expect(String(Cause.squash(exit.cause))).toContain(text)
    })

  for (const name of ["edit", "multiedit", "apply_patch", "write", "hashline"] as const) {
    it.instance(name, () =>
      Effect.gen(function* () {
        const fs = yield* FSUtil.Service
        const file = path.join((yield* TestInstance).directory, "file.txt")
        yield* fs.writeWithDirs(file, ORIGINAL)
        const ctx = context(file, () => fs.writeWithDirs(file, THEIRS).pipe(Effect.orDie))
        const run = name === "hashline" ? hashline : tools[name]
        yield* refused(run({ file, from: "top = 0", to: "top = 1" }, ctx), "was changed by someone else")
        expect(yield* fs.readFileString(file)).toBe(THEIRS)
      }),
    )
  }

  it.instance("notebook_edit", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const file = path.join((yield* TestInstance).directory, "a.ipynb")
      const book = (source: string) =>
        JSON.stringify({ cells: [{ id: "a", cell_type: "markdown", metadata: {}, source: [source] }], metadata: {}, nbformat: 4, nbformat_minor: 5 })
      yield* fs.writeWithDirs(file, book("old"))
      const tool = yield* (yield* NotebookEditTool).init()
      const ctx = context(file, () => fs.writeWithDirs(file, book("theirs")).pipe(Effect.orDie))
      yield* refused(
        tool.execute({ notebook_path: file, cell_id: "a", new_source: "mine", edit_mode: "replace" }, ctx),
        "was changed by someone else",
      )
      expect(yield* fs.readFileString(file)).toBe(book("theirs"))
    }),
  )

  it.instance("a new file that appeared in the meantime is kept, a deleted one is not brought back", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const file = path.join((yield* TestInstance).directory, "new.txt")
      const write = yield* (yield* WriteTool).init()
      const appears = context(file, () => fs.writeWithDirs(file, THEIRS).pipe(Effect.orDie))
      yield* refused(write.execute({ filePath: file, content: "mine" }, appears), "was changed by someone else")
      expect(yield* fs.readFileString(file)).toBe(THEIRS)
      const goes = context(file, () => fs.remove(file).pipe(Effect.orDie))
      yield* refused(tools.edit({ file, from: "top = 0", to: "top = 1" }, goes), "was deleted or moved")
      expect(yield* fs.existsSafe(file)).toBe(false)
    }),
  )

  it.instance("a patch over two files writes neither when one changed", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const dir = (yield* TestInstance).directory
      const [a, b] = [path.join(dir, "a.txt"), path.join(dir, "b.txt")]
      yield* fs.writeWithDirs(a, ORIGINAL)
      yield* fs.writeWithDirs(b, ORIGINAL)
      const tool = yield* (yield* ApplyPatchTool).init()
      const ctx = context(a, () => fs.writeWithDirs(b, THEIRS).pipe(Effect.orDie))
      const patchText = `*** Begin Patch\n${[a, b].map((f) => `*** Update File: ${f}\n@@\n-top = 0\n+top = 1`).join("\n")}\n*** End Patch`
      yield* refused(tool.execute({ patchText }, ctx), "was changed by someone else")
      expect(yield* fs.readFileString(a)).toBe(ORIGINAL)
      expect(yield* fs.readFileString(b)).toBe(THEIRS)
    }),
  )
})

describe("replacement text", () => {
  for (const replaceAll of [false, true]) {
    it.instance(`multiedit writes dollar signs as they are (replaceAll ${replaceAll})`, () =>
      Effect.gen(function* () {
        const fs = yield* FSUtil.Service
        const file = path.join((yield* TestInstance).directory, "run.sh")
        yield* fs.writeWithDirs(file, "pid=OLD\n")
        const tool = yield* (yield* MultiEditTool).init()
        const newString = "$$ $& $' $`"
        yield* tool.execute(
          { filePath: file, edits: [{ oldString: "OLD", newString, replaceAll }] },
          context(file, () => Effect.void),
        )
        expect(yield* fs.readFileString(file)).toBe(`pid=${newString}\n`)
      }),
    )
  }

  it.instance("edit with replaceAll writes dollar signs as they are", () =>
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      const file = path.join((yield* TestInstance).directory, "run.sh")
      yield* fs.writeWithDirs(file, "a=OLD\nb=OLD\n")
      const tool = yield* (yield* EditTool).init()
      const newString = "$$ $& $' $`"
      yield* tool.execute(
        { filePath: file, oldString: "OLD", newString, replaceAll: true },
        context(file, () => Effect.void),
      )
      expect(yield* fs.readFileString(file)).toBe(`a=${newString}\nb=${newString}\n`)
    }),
  )
})
