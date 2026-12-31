import { expect } from "bun:test"
import { Effect, Layer } from "effect"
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
import { TaskRegistryNode } from "@/effect/shared-nodes"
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
import { SessionID } from "../../src/session/schema"
import { SystemPrompt } from "../../src/session/system"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { Database } from "@opencode-ai/core/database/database"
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
import { TaskRegistry } from "@opencode-ai/task/registry"

// Fake-LLM turn harness for the read-reuse feature: the same wiring as
// test/session/task-gate-turn.test.ts (makeHttp / cfg / useServerConfig), copied
// so this file does not depend on that suite's private helpers.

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
      startAuth: () => Effect.die("unexpected MCP auth in task-gate tests"),
      authenticate: () => Effect.die("unexpected MCP auth in task-gate tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in task-gate tests"),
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

// Reproduces what the harness DCP plugin does to the in-memory tool output:
// it appends a marker to a tool part's output. The reuse guard must not depend
// on text a transform can change outside the payload the model actually read.
const MARKER = "\n<dcp-message-id>m0003</dcp-message-id>"

const pluginStub = Layer.effect(
  Plugin.Service,
  Effect.gen(function* () {
    const real = yield* Plugin.Service
    return Plugin.Service.of({
      trigger: (name: string, input: never, output: any) =>
        name === "experimental.chat.messages.transform"
          ? Effect.sync(() => {
              const messages = (output as { messages?: Array<{ parts?: Array<any> }> }).messages ?? []
              for (const msg of messages) {
                for (const part of msg.parts ?? []) {
                  if (part?.type !== "tool") continue
                  if (part.state?.status !== "completed") continue
                  if (typeof part.state.output !== "string") continue
                  part.state.output = part.state.output + MARKER
                }
              }
              return output
            })
          : real.trigger(name as never, input, output as never),
      list: () => real.list(),
      init: () => real.init(),
      reloadFileHooks: () => real.reloadFileHooks(),
    } as never)
  }),
).pipe(
  Layer.provide(
    LayerNode.compile(Plugin.node, [
      [Location.node, Location.boundNode(Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }))],
    ]),
  ),
)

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
    [Plugin.node, pluginStub],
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

const useServerConfig = Effect.fn("task-gate.useServerConfig")(function* () {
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

const withTasks = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(LayerNode.compile(TaskRegistryNode)))

const nudges = Effect.fn("task-gate.nudges")(function* (sessionID: SessionID) {
  const msgs = yield* MessageV2.filterCompactedEffect(sessionID)
  return msgs
    .filter((m) => m.info.role === "user")
    .flatMap((m) => m.parts)
    .filter((p) => p.type === "text" && p.synthetic === true && p.text.includes("still unfinished"))
})

const addTask = (sessionID: SessionID, summary: string) =>
  withTasks(
    Effect.gen(function* () {
      const registry = yield* TaskRegistry.Service
      return yield* registry.create({ session_id: sessionID, summary })
    }),
  )

const readParts = Effect.fn("read-reuse.readParts")(function* (sessionID: SessionID) {
  const msgs = yield* MessageV2.filterCompactedEffect(sessionID)
  return msgs
    .flatMap((m) => m.parts)
    .filter((p): p is Extract<typeof p, { type: "tool" }> => p.type === "tool" && p.tool === "read")
    .map((p) => ({ output: (p.state as { output?: string }).output ?? "", metadata: (p.state as { metadata?: unknown }).metadata }))
})

it.instance("a repeated read of the same file in the same turn reuses the earlier output", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const fs = yield* FSUtil.Service
    const file = path.join(dir, "notes.txt")
    yield* fs.writeWithDirs(file, "alpha line one\nbeta line two\n")
    yield* fs.writeWithDirs(path.join(dir, "AGENTS.md"), "Project instruction line.\n")
    const chat = yield* sessions.create({ title: "Read reuse turn", permission: allowAll })

    yield* llm.tool("read", { filePath: file })
    yield* llm.tool("read", { filePath: file })
    yield* llm.text("done")

    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      parts: [{ type: "text", text: "read it twice" }],
    })

    const reads = yield* readParts(chat.id)
    expect(reads.length).toBe(2)
    const msgs2 = yield* MessageV2.filterCompactedEffect(chat.id)
    expect(reads[0]!.output).toContain("<content>")
    expect(reads[1]!.output).toContain("File unchanged since the read at")
  }),
)

it.instance("a repeated read in the next turn of the same session reuses the earlier output", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const fs = yield* FSUtil.Service
    const file = path.join(dir, "notes.txt")
    yield* fs.writeWithDirs(file, "alpha line one\nbeta line two\n")
    const chat = yield* sessions.create({ title: "Read reuse next turn", permission: allowAll })

    yield* llm.tool("read", { filePath: file })
    yield* llm.text("done")
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      parts: [{ type: "text", text: "read it" }],
    })

    yield* llm.tool("read", { filePath: file })
    yield* llm.text("done again")
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      parts: [{ type: "text", text: "read it again" }],
    })

    const reads = yield* readParts(chat.id)
    expect(reads.length).toBe(2)
    expect(reads[1]!.output).toContain("File unchanged since the read at")
  }),
)
