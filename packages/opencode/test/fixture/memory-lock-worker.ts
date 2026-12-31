import fs from "fs/promises"
import path from "path"
import { Cause, Effect, Exit } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { InstanceRef } from "@opencode-ai/core/effect/instance-ref"
import { LSP } from "@/lsp/lsp"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Format } from "@/format"
import { Truncate } from "@/tool/truncate"
import { Agent } from "@/agent/agent"
import { EditTool } from "@/tool/edit"
import { HashlineEditTool } from "@/tool/hashline"
import { fileTag } from "@/tool/hashline-core"
import { MultiEditTool } from "@/tool/multiedit"
import { SessionID, MessageID, PartID } from "@/session/schema"
import * as Tool from "@/tool/tool"

type Msg = {
  tool?: "edit" | "multiedit" | "hashline_edit"
  filePath: string
  side: string
  rounds: number
  barrierDir: string
  resultPath: string
  projectDir: string
}

const msg: Msg = JSON.parse(process.argv[2])

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

async function waitFor(file: string) {
  while (!(await fs.stat(file).then(() => true).catch(() => false))) await sleep(1)
}

async function mark(dir: string, name: string) {
  await fs.writeFile(path.join(dir, name), String(process.pid))
}

const layer = AppNodeBuilder.build(
  LayerNode.group([LSP.node, FSUtil.node, Format.node, EventV2Bridge.node, Truncate.node, Agent.node, EffectFlock.node]),
)

const sessionID = SessionID.make(`ses_memlock_${msg.side}`)
const messageID = MessageID.make("msg_memlock_read")
const readPart = {
  id: PartID.make("prt_memlock_read"),
  messageID,
  sessionID,
  type: "tool" as const,
  tool: "read",
  callID: "call_memlock_read",
  state: {
    status: "completed" as const,
    input: { filePath: msg.filePath },
    output: "",
    title: `Read ${msg.filePath}`,
    metadata: {},
    time: { start: 0, end: 0 },
  },
}

const ctx: Tool.Context = {
  sessionID,
  messageID,
  callID: "",
  agent: "build",
  abort: new AbortController().signal,
  messages: [
    {
      info: { id: messageID, sessionID, role: "assistant" },
      parts: [readPart],
    },
  ] as unknown as Tool.Context["messages"],
  metadata: () => Effect.void,
  ask: () => Effect.void,
}

const instance = {
  directory: msg.projectDir,
  worktree: msg.projectDir,
  project: {
    id: "proj",
    directory: msg.projectDir,
    worktree: msg.projectDir,
    time: { created: Date.now(), updated: Date.now() },
    sandboxes: [],
  },
}

await Effect.runPromise(
  Effect.gen(function* () {
    const edit = yield* (yield* EditTool).init()
    const multiedit = yield* (yield* MultiEditTool).init()
    const hashline = yield* (yield* HashlineEditTool).init()
    const execute = (text: string) =>
      Effect.gen(function* () {
        const newString = `${text}\nEND-MARKER`
        if (msg.tool === "multiedit")
          return yield* multiedit.execute({ filePath: msg.filePath, edits: [{ oldString: "END-MARKER", newString }] }, ctx)
        if (msg.tool === "hashline_edit") {
          const body = yield* Effect.promise(() => fs.readFile(msg.filePath, "utf-8"))
          return yield* hashline.execute(
            { filePath: msg.filePath, tag: fileTag(body), ops: [{ op: "insert_after", start: 1, lines: [text] }] },
            ctx,
          )
        }
        return yield* edit.execute({ filePath: msg.filePath, oldString: "END-MARKER", newString }, ctx)
      })
    for (let round = 0; round < msg.rounds; round++) {
      yield* Effect.promise(() => mark(msg.barrierDir, `ready-${round}-${msg.side}`))
      yield* Effect.promise(() => waitFor(path.join(msg.barrierDir, `go-${round}`)))
      const started = performance.now()
      const exit = yield* execute(`${msg.side}-R${round}`)
        .pipe(Effect.provideService(InstanceRef, instance as never), Effect.exit)
      const ms = performance.now() - started
      const ok = Exit.isSuccess(exit)
      const error = Exit.isFailure(exit) ? Cause.pretty(exit.cause) : ""
      yield* Effect.promise(() =>
        fs.appendFile(msg.resultPath, JSON.stringify({ side: msg.side, round, ok, ms, error }) + "\n"),
      )
      yield* Effect.promise(() => mark(msg.barrierDir, `done-${round}-${msg.side}`))
    }
  }).pipe(Effect.provide(layer)),
)
