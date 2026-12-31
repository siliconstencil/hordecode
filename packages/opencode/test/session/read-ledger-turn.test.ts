import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { readFileSync, symlinkSync, utimesSync, writeFileSync } from "fs"
import path from "path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SupervisorNode } from "@/effect/supervisor-node"
import { SupervisorRegistryNode } from "@/effect/shared-nodes"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Command } from "../../src/command"
import { Config } from "@/config/config"
import { LSP } from "@/lsp/lsp"
import { MCP } from "../../src/mcp"
import { Permission } from "../../src/permission"
import { Plugin } from "../../src/plugin"
import { Provider as ProviderSvc } from "@/provider/provider"
import { Env } from "../../src/env"
import { Git } from "../../src/git"
import { Image } from "../../src/image/image"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "@/session/session"
import { ReadLedger } from "../../src/tool/read-ledger"
import { assertFileRead } from "../../src/tool/read-state"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { PartID, SessionID } from "../../src/session/schema"
import { PartTable } from "@opencode-ai/core/session/sql"
import { SystemPrompt } from "../../src/session/system"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { Database } from "@opencode-ai/core/database/database"
import { Database as StorageDb } from "@opencode-ai/core/storage"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Skill } from "../../src/skill"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"

// Fake-LLM turn harness: the same wiring as test/session/prompt.test.ts
// (makeHttp / providerCfg / useServerConfig), copied minimally so this file
// does not depend on that suite's private helpers.

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const noopBootstrapLayer = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))

const checkpointStub = Layer.succeed(
  SessionCheckpoint.Service,
  SessionCheckpoint.Service.of({
    hasCheckpoint: () => Effect.succeed(false),
    lastBoundary: () => Effect.succeed(undefined),
    insertRebuildBoundary: () => Effect.succeed(false),
    isWriterRunning: () => Effect.succeed(false),
    tryStartCheckpointWriter: () => Effect.succeed("skipped" as const),
    waitForWriter: () => Effect.succeed("no-writer" as const),
    waitForWriterSettlement: () => Effect.succeed({ outcome: "no-writer" } as const),
    drainWriters: () => Effect.succeed({ drained: 0, timedOut: 0 }),
    hasMemoryOrTasks: () => Effect.succeed(false),
    loadLatest: () => Effect.succeed(undefined),
    loadCheckpoints: () => Effect.succeed([]),
    renderIndex: () => Effect.succeed(""),
    renderRebuildContext: () => Effect.succeed(""),
    maybeCheckpointOnIdle: () => Effect.succeed("skipped" as const),
  }),
)
const pruneStub = Layer.succeed(
  SessionPrune.Service,
  SessionPrune.Service.of({
    resetThresholds: () => Effect.void,
    fireCheckpoints: () => Effect.void,
  }),
)
const checkpointNode = LayerNode.make({ service: SessionCheckpoint.Service, layer: checkpointStub, deps: [] })
const pruneNode = LayerNode.make({ service: SessionPrune.Service, layer: pruneStub, deps: [] })

const lsp = Layer.succeed(
  LSP.Service,
  LSP.Service.of({
    init: () => Effect.void,
    status: () => Effect.succeed([]),
    hasClients: () => Effect.succeed(false),
    touchFile: () => Effect.void,
    diagnostics: () => Effect.succeed({}),
    hover: () => Effect.succeed(undefined),
    definition: () => Effect.succeed([]),
    references: () => Effect.succeed([]),
    implementation: () => Effect.succeed([]),
    documentSymbol: () => Effect.succeed([]),
    workspaceSymbol: () => Effect.succeed([]),
    prepareCallHierarchy: () => Effect.succeed([]),
    incomingCalls: () => Effect.succeed([]),
    outgoingCalls: () => Effect.succeed([]),
  }),
)

const makeMcp = () =>
  Layer.succeed(
    MCP.Service,
    MCP.Service.of({
      status: () => Effect.succeed({}),
      clients: () => Effect.succeed({}),
      instructions: () => Effect.succeed([]),
      tools: () => Effect.succeed({}),
      prompts: () => Effect.succeed({}),
      resources: () => Effect.succeed({}),
      resourceTemplates: () => Effect.succeed({}),
      add: () => Effect.succeed({ status: { status: "disabled" as const } }),
      connect: () => Effect.void,
      disconnect: () => Effect.void,
      getPrompt: () => Effect.die("unexpected MCP prompt request"),
      readResource: () => Effect.die("unexpected MCP resource read"),
      startAuth: () => Effect.die("unexpected MCP auth in read-ledger tests"),
      authenticate: () => Effect.die("unexpected MCP auth in read-ledger tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in read-ledger tests"),
      removeAuth: () => Effect.void,
      supportsOAuth: () => Effect.succeed(false),
      hasStoredTokens: () => Effect.succeed(false),
      getAuthStatus: () => Effect.succeed("not_authenticated" as const),
    }),
  )

const runtimeFlags = RuntimeFlags.layer({ experimentalEventSystem: true })
const testLLMServerNode = LayerNode.make({ service: TestLLMServer, layer: TestLLMServer.layer, deps: [] })

const promptRoot = LayerNode.group([
  SessionPrompt.node,
  Session.node,
  SessionProjector.node,
  MessageV2.node,
  Snapshot.node,
  LLM.node,
  Env.node,
  AgentSvc.node,
  Command.node,
  Permission.node,
  Plugin.node,
  Config.node,
  ProviderSvc.node,
  LSP.node,
  MCP.node,
  FSUtil.node,
  BackgroundJob.node,
  SessionStatus.node,
  SessionRunState.node,
  Database.node,
  EventV2Bridge.node,
  Question.node,
  Todo.node,
  ToolRegistry.node,
  Skill.node,
  Git.node,
  Ripgrep.node,
  Format.node,
  Truncate.node,
  SessionProcessor.node,
  Image.node,
  SessionCompaction.node,
  SessionRevert.node,
  Instruction.node,
  SystemPrompt.node,
  CrossSpawnSpawner.node,
  RuntimeFlags.node,
  SupervisorNode,
  SupervisorRegistryNode,
])

function makeHttp() {
  const root = LayerNode.group([promptRoot, testLLMServerNode])
  return LayerNode.compile(root, [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp()],
    [RuntimeFlags.node, runtimeFlags],
    [Location.node, Location.boundNode(Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }))],
    [checkpointNode, checkpointStub],
    [pruneNode, pruneStub],
    [InstanceStore.bootstrapNode, noopBootstrapLayer],
  ] as const)
}

const it = testEffect(makeHttp())

const cfg = (url: string): Partial<ConfigV1.Info> => ({
  provider: {
    test: {
      name: "Test",
      id: "test",
      env: [],
      npm: "@ai-sdk/openai-compatible",
      models: {
        "test-model": {
          id: "test-model",
          name: "Test Model",
          attachment: false,
          reasoning: false,
          temperature: false,
          tool_call: true,
          release_date: "2025-01-01",
          limit: { context: 100000, output: 10000 },
          cost: { input: 0, output: 0 },
          options: {},
        },
      },
      options: {
        apiKey: "test-key",
        baseURL: url,
      },
    },
  },
} as Partial<ConfigV1.Info>)

const useServerConfig = Effect.fn("read-ledger.useServerConfig")(function* () {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(
    path.join(dir, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...cfg(llm.url) }),
  )
  return { dir, llm }
})

const allowAll = [{ permission: "*", pattern: "*", action: "allow" as const }]

const toolPart = Effect.fn("read-ledger.toolPart")(function* (sessionID: SessionID, tool: string) {
  const msgs = yield* MessageV2.filterCompactedEffect(sessionID)
  return msgs.flatMap((msg) => msg.parts).find((part) => part.type === "tool" && part.tool === tool)
})

// The edit gate used to scan the conversation for a completed `read`, so a file the model had just
// written was rejected on the next edit.
it.instance("a file written earlier in the turn can be edited without a read", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger write then edit", permission: allowAll })
    const target = path.join(dir, "notes.txt")

    yield* llm.tool("write", { filePath: target, content: "alpha\n" })
    yield* llm.tool("edit", { filePath: target, oldString: "alpha", newString: "beta" })
    yield* llm.text("done")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const edit = yield* toolPart(chat.id, "edit")
    expect(edit?.type === "tool" ? edit.state.status : undefined).toBe("completed")
    expect(readFileSync(target, "utf8")).toBe("beta\n")
  }),
)

it.instance("an edit of a file changed on disk after the read is refused", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger changed file", permission: allowAll })
    const target = path.join(dir, "shared.txt")
    writeFileSync(target, "alpha\n")

    yield* llm.tool("read", { filePath: target })
    // The file changes between the read and the edit: another program, a formatter, the user.
    yield* llm.tool("bash", { command: `printf 'alpha changed elsewhere\\n' > '${target}'`, description: "change file" })
    yield* llm.tool("edit", { filePath: target, oldString: "alpha", newString: "beta" })
    yield* llm.text("done")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const edit = yield* toolPart(chat.id, "edit")
    expect(edit?.type === "tool" ? edit.state.status : undefined).toBe("error")
    expect(edit?.type === "tool" && edit.state.status === "error" ? edit.state.error : "").toContain("changed on disk")
    expect(readFileSync(target, "utf8")).toBe("alpha changed elsewhere\n")
  }),
)

it.instance("session create with contextFrom copies the parent's read ledger to a full-context child", () =>
  Effect.gen(function* () {
    const { dir } = yield* useServerConfig()
    const sessions = yield* Session.Service
    const parent = yield* sessions.create({ title: "Ledger parent", permission: allowAll })
    const target = path.join(dir, "inherited.txt")
    writeFileSync(target, "alpha\n")
    ReadLedger.note({ sessionID: parent.id, tool: "read", args: { filePath: target } })

    const child = yield* sessions.create({ parentID: parent.id, contextFrom: parent.id, title: "Ledger child" })
    expect(() => assertFileRead({ sessionID: child.id, messages: [] } as never, target, "edit")).not.toThrow()

    const fresh = yield* sessions.create({ parentID: parent.id, title: "Fresh child" })
    expect(() => assertFileRead({ sessionID: fresh.id, messages: [] } as never, target, "edit")).toThrow(
      "has not been read in this conversation",
    )
  }),
)

it.instance("a persisted read survives a restart whose visible history lost the read part", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger restart", permission: allowAll })
    const target = path.join(dir, "restart.txt")
    writeFileSync(target, "alpha\n")

    yield* llm.tool("read", { filePath: target })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const visible = msgs.map((msg) => ({
      ...msg,
      parts: msg.parts.filter((part) => !(part.type === "tool" && part.tool === "read")),
    }))

    // A restart clears the in-process ledger; compaction can remove the read part
    // from the history the next turn sees.
    ReadLedger.clear(chat.id)
    expect(() => assertFileRead({ sessionID: chat.id, messages: visible } as never, target, "edit")).not.toThrow()
  }),
)

it.instance("a persisted own write survives a restart whose visible history lost the write part", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger restart own write", permission: allowAll })
    const target = path.join(dir, "own-write.txt")

    yield* llm.tool("write", { filePath: target, content: "alpha\n" })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const visible = msgs.map((msg) => ({
      ...msg,
      parts: msg.parts.filter((part) => !(part.type === "tool" && part.tool === "write")),
    }))

    ReadLedger.clear(chat.id)
    expect(() => assertFileRead({ sessionID: chat.id, messages: visible } as never, target, "edit")).not.toThrow()

    // The same file rewritten by someone else after the agent's write is still refused.
    ReadLedger.clear(chat.id)
    const later = new Date(Date.now() + 60_000)
    utimesSync(target, later, later)
    expect(() => assertFileRead({ sessionID: chat.id, messages: visible } as never, target, "edit")).toThrow(
      "changed on disk",
    )
  }),
)

it.instance("a persisted apply_patch part survives a restart whose visible history lost the part", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger restart apply patch", permission: allowAll })
    const target = path.join(dir, "patched.txt")
    writeFileSync(target, "alpha\n")

    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })
    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const messageID = msgs.find((msg) => msg.info.role === "assistant")!.info.id
    const now = Date.now()
    StorageDb.use((db) =>
      db
        .insert(PartTable)
        .values({
          id: PartID.ascending(),
          message_id: messageID,
          session_id: chat.id,
          time_created: now,
          time_updated: now,
          data: {
            type: "tool",
            tool: "apply_patch",
            callID: "call_patch",
            state: {
              status: "completed",
              input: {
                patchText: `*** Begin Patch\n*** Update File: ${target}\n@@\n-alpha\n+beta\n*** End Patch`,
              },
              output: "ok",
              title: "ok",
              metadata: {},
              time: { start: now - 1, end: now },
            },
          } as never,
        })
        .run(),
    )

    ReadLedger.clear(chat.id)
    expect(() => assertFileRead({ sessionID: chat.id, messages: [] } as never, target, "edit")).not.toThrow()
  }),
)

it.instance("an own write still visible in the conversation satisfies the gate after a restart", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger restart visible write", permission: allowAll })
    const target = path.join(dir, "own-write-visible.txt")

    yield* llm.tool("write", { filePath: target, content: "alpha\n" })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    ReadLedger.clear(chat.id)
    expect(() => assertFileRead({ sessionID: chat.id, messages: msgs } as never, target, "edit")).not.toThrow()
  }),
)

it.instance("a formatter rewriting the agent's own write does not make its next edit stale", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const fs = yield* FSUtil.Service
    yield* fs.writeWithDirs(
      path.join(dir, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        ...cfg(llm.url),
        formatter: { append: { command: ["sh", "-c", 'echo formatted >> "$0"', "$FILE"], extensions: [".fmt"] } },
      }),
    )
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger formatter", permission: allowAll })
    const target = path.join(dir, "formatted.fmt")

    yield* llm.tool("write", { filePath: target, content: "alpha\n" })
    yield* llm.tool("edit", { filePath: target, oldString: "alpha", newString: "beta" })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const edit = yield* toolPart(chat.id, "edit")
    expect(edit?.type === "tool" ? edit.state.status : undefined).toBe("completed")
    expect(readFileSync(target, "utf8")).toContain("formatted")
  }),
)

it.instance("with memory writes off the paths reminder names no missing project MEMORY.md", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const fs = yield* FSUtil.Service
    yield* fs.writeWithDirs(
      path.join(dir, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        ...cfg(llm.url),
        memory: { disable_write: true },
      }),
    )
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Memory paths writes off", permission: allowAll })

    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const reminder = msgs
      .flatMap((msg) => msg.parts)
      .flatMap((part) => (part.type === "text" && part.text.includes("Memory paths for this conversation") ? [part.text] : []))
      .join("\n")
    expect(reminder).toContain("none exists for this project and memory writes are off")
    expect(reminder).not.toContain("MEMORY.md")
  }),
)

it.instance("a forked conversation keeps reads recorded before the fork point", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const parent = yield* sessions.create({ title: "Ledger fork parent", permission: allowAll })
    const before = path.join(dir, "before-fork.txt")
    const after = path.join(dir, "after-fork.txt")
    writeFileSync(before, "alpha\n")
    writeFileSync(after, "beta\n")

    yield* llm.tool("read", { filePath: before })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: parent.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const child = yield* sessions.fork({ sessionID: parent.id })
    const childMsgs = yield* sessions.messages({ sessionID: child.id })
    ReadLedger.clear(child.id)
    expect(() => assertFileRead({ sessionID: child.id, messages: childMsgs } as never, before, "edit")).not.toThrow()

    // Reads the parent performs after the fork point are not part of the child conversation.
    ReadLedger.note({ sessionID: parent.id, tool: "read", args: { filePath: after } })
    expect(() => assertFileRead({ sessionID: child.id, messages: childMsgs } as never, after, "edit")).toThrow(
      "has not been read in this conversation",
    )
  }),
)

it.instance("a persisted read is refused when the file changed after that read", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger restart changed", permission: allowAll })
    const target = path.join(dir, "restart-changed.txt")
    writeFileSync(target, "alpha\n")

    yield* llm.tool("read", { filePath: target })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const visible = msgs.map((msg) => ({
      ...msg,
      parts: msg.parts.filter((part) => !(part.type === "tool" && part.tool === "read")),
    }))
    writeFileSync(target, "changed elsewhere\n")

    ReadLedger.clear(chat.id)
    expect(() => assertFileRead({ sessionID: chat.id, messages: visible } as never, target, "edit")).toThrow(
      "changed on disk",
    )
  }),
)

it.instance("a persisted read is refused when the file is rewritten at the same size", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger restart same size", permission: allowAll })
    const target = path.join(dir, "restart-same-size.txt")
    writeFileSync(target, "alpha\n")

    yield* llm.tool("read", { filePath: target })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const visible = msgs.map((msg) => ({
      ...msg,
      parts: msg.parts.filter((part) => !(part.type === "tool" && part.tool === "read")),
    }))
    // Same byte count, newer mtime: only the mtime comparison can catch this.
    writeFileSync(target, "bravo\n")
    const later = new Date(Date.now() + 2000)
    utimesSync(target, later, later)

    ReadLedger.clear(chat.id)
    expect(() => assertFileRead({ sessionID: chat.id, messages: visible } as never, target, "edit")).toThrow(
      "changed on disk",
    )
  }),
)

it.instance("a persisted read matches a file read through a symlink alias", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "Ledger restart symlink", permission: allowAll })
    const target = path.join(dir, "real.txt")
    const alias = path.join(dir, "alias.txt")
    writeFileSync(target, "alpha\n")
    symlinkSync(target, alias)

    yield* llm.tool("read", { filePath: alias })
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "go" }] })

    const msgs = yield* sessions.messages({ sessionID: chat.id })
    const visible = msgs.map((msg) => ({
      ...msg,
      parts: msg.parts.filter((part) => !(part.type === "tool" && part.tool === "read")),
    }))

    // The alias basename differs from the edited file's, so the recent-reads
    // pass has to resolve it through canon().
    ReadLedger.clear(chat.id)
    expect(() => assertFileRead({ sessionID: chat.id, messages: visible } as never, target, "edit")).not.toThrow()
  }),
)
