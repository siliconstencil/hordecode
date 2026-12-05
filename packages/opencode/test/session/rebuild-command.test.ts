import { describe } from "bun:test"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { eq } from "drizzle-orm"
import { EventV2Bridge } from "@/event-v2-bridge"
import { expect } from "bun:test"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer } from "effect"
import path from "path"
import { fileURLToPath } from "url"
import { NamedError } from "@opencode-ai/core/util/error"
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
import { SessionMessageTable } from "@opencode-ai/core/session/sql"
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt } from "../../src/session/prompt"
import { CompactionGuard } from "../../src/session/compaction-guard"
import { GlobalBus } from "@/bus/global"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { SessionV2 } from "@opencode-ai/core/session"
import { SessionExecution } from "@opencode-ai/core/session/execution"
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "@opencode-ai/core/shell"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { SupervisorNode } from "@/effect/supervisor-node"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { TestInstance } from "../fixture/fixture"
import { awaitWithTimeout, pollWithTimeout, testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { LocationServiceMap, locationServiceMapLayer } from "@opencode-ai/core/location-services"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"

const noopBootstrapLayer = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
import { SessionPrune } from "@opencode-ai/core/session/prune"

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

const ref = {
  providerID: ProviderV2.ID.make("test"),
  modelID: ModelV2.ID.make("test-model"),
}

// Stub the checkpoint/prune services: their real defaultLayers pull heavy
// dependency trees (core Config -> Auth/Account/Npm -> Database) that these
// prompt tests do not provide. Layer.mock throws UnimplementedError as a
// DEFECT which .catch() cannot intercept, so Layer.succeed is used.
//
// Mutable checkpoint double: each test resets it, so the shipped command path
// is asserted against the case it declares (rebuilt / writer failed / running).
const cp = {
  has: false,
  boundary: undefined as MessageID | undefined,
  insert: false,
  render: "",
  running: [] as boolean[],
  inserted: 0,
  started: 0,
  lastInsert: undefined as { agentID?: string } | undefined,
}
const resetCP = () => {
  cp.has = false
  cp.boundary = undefined
  cp.insert = false
  cp.render = ""
  cp.running = []
  cp.inserted = 0
  cp.started = 0
  cp.lastInsert = undefined
}
const checkpointStub = Layer.succeed(
  SessionCheckpoint.Service,
  SessionCheckpoint.Service.of({
    hasCheckpoint: () => Effect.sync(() => cp.has),
    lastBoundary: () => Effect.sync(() => cp.boundary),
    insertRebuildBoundary: (input) =>
      Effect.sync(() => {
        cp.inserted += 1
        cp.lastInsert = input
        return cp.insert
      }),
    isWriterRunning: () => Effect.sync(() => cp.running.shift() ?? false),
    tryStartCheckpointWriter: () =>
      Effect.sync(() => {
        cp.started += 1
        return "started" as const
      }),
    waitForWriter: () => Effect.succeed("timeout" as const),
    waitForWriterSettlement: () => Effect.succeed({ outcome: "timeout" } as const),
    drainWriters: () => Effect.succeed({ drained: 0, timedOut: 0 }),
    hasMemoryOrTasks: () => Effect.succeed(false),
    loadLatest: () => Effect.succeed(undefined),
    loadCheckpoints: () => Effect.succeed([]),
    renderIndex: () => Effect.succeed(""),
    renderRebuildContext: () => Effect.succeed(cp.render),
    maybeCheckpointOnIdle: () => Effect.succeed("skipped" as const),
  }),
)
const pruneStub = Layer.succeed(
  SessionPrune.Service,
  SessionPrune.Service.of({
    prune: () => Effect.void,
    resetThresholds: () => Effect.void,
    fireCheckpoints: () => Effect.void,
    maxThresholdCrossed: () => Effect.succeed(false),
  }),
)
const checkpointNode = LayerNode.make({ service: SessionCheckpoint.Service, layer: checkpointStub, deps: [] })
const pruneNode = LayerNode.make({ service: SessionPrune.Service, layer: pruneStub, deps: [] })

function withSh<A, E, R>(fx: () => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const prev = process.env.SHELL
      process.env.SHELL = "/bin/sh"
      Shell.preferred.reset()
      return prev
    }),
    () => fx(),
    (prev) =>
      Effect.sync(() => {
        if (prev === undefined) delete process.env.SHELL
        else process.env.SHELL = prev
        Shell.preferred.reset()
      }),
  )
}

function toolPart(parts: SessionV1.Part[]) {
  return parts.find((part): part is SessionV1.ToolPart => part.type === "tool")
}

type CompletedToolPart = SessionV1.ToolPart & { state: SessionV1.ToolStateCompleted }
type ErrorToolPart = SessionV1.ToolPart & { state: SessionV1.ToolStateError }

function completedTool(parts: SessionV1.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("completed")
  return part?.state.status === "completed" ? (part as CompletedToolPart) : undefined
}

function errorTool(parts: SessionV1.Part[]) {
  const part = toolPart(parts)
  expect(part?.state.status).toBe("error")
  return part?.state.status === "error" ? (part as ErrorToolPart) : undefined
}

function makeMcp(instructions: MCP.ServerInstructions[] = []) {
  return Layer.succeed(
    MCP.Service,
    MCP.Service.of({
      status: () => Effect.succeed({}),
      clients: () => Effect.succeed({}),
      instructions: () => Effect.succeed(instructions),
      tools: () => Effect.succeed({}),
      prompts: () => Effect.succeed({}),
      resources: () => Effect.succeed({}),
      resourceTemplates: () => Effect.succeed({}),
      add: () => Effect.succeed({ status: { status: "disabled" as const } }),
      connect: () => Effect.void,
      disconnect: () => Effect.void,
      getPrompt: () => Effect.succeed(undefined),
      readResource: () => Effect.succeed(undefined),
      startAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      authenticate: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in prompt-effect tests"),
      removeAuth: () => Effect.void,
      supportsOAuth: () => Effect.succeed(false),
      hasStoredTokens: () => Effect.succeed(false),
      getAuthStatus: () => Effect.succeed("not_authenticated" as const),
    }),
  )
}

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

const processorCreateStarted: Array<() => void> = []
const blockingProcessor = Layer.succeed(
  SessionProcessor.Service,
  SessionProcessor.Service.of({
    create: () => Effect.sync(() => processorCreateStarted.shift()?.()).pipe(Effect.andThen(Effect.never)),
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
])

function makePrompt(input?: { mcpInstructions?: MCP.ServerInstructions[]; processor?: "blocking" }) {
  const replacements = [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp(input?.mcpInstructions)],
    [RuntimeFlags.node, runtimeFlags],
    [Location.node, Location.boundNode(Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }))],
    [checkpointNode, checkpointStub],
    [pruneNode, pruneStub],
    [InstanceStore.bootstrapNode, noopBootstrapLayer],
  ] as const
  if (input?.processor === "blocking") {
    return LayerNode.compile(promptRoot, [...replacements, [SessionProcessor.node, blockingProcessor]])
  }
  return LayerNode.compile(promptRoot, replacements)
}

function makeHttp(input?: { mcpInstructions?: MCP.ServerInstructions[]; processor?: "blocking" }) {
  const root = LayerNode.group([promptRoot, testLLMServerNode])
  const replacements = [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp(input?.mcpInstructions)],
    [RuntimeFlags.node, runtimeFlags],
    [Location.node, Location.boundNode(Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }))],
    [checkpointNode, checkpointStub],
    [pruneNode, pruneStub],
    [InstanceStore.bootstrapNode, noopBootstrapLayer],
  ] as const
  if (input?.processor === "blocking") {
    return LayerNode.compile(root, [...replacements, [SessionProcessor.node, blockingProcessor]])
  }
  return LayerNode.compile(root, replacements)
}

function makeHttpNoLLMServer(input?: { mcpInstructions?: MCP.ServerInstructions[]; processor?: "blocking" }) {
  return makePrompt(input)
}

const it = testEffect(makeHttp())
const noLLMServer = testEffect(makeHttpNoLLMServer())
const raceNoLLMServer = testEffect(makeHttpNoLLMServer({ processor: "blocking" }))
const withMcpInstructions = testEffect(
  makeHttp({
    mcpInstructions: [
      {
        name: "guide-server",
        instructions: "Use lookup before mutate.",
        tools: ["guide-server_lookup"],
      },
    ],
  }),
)
const unix = process.platform !== "win32" ? it.instance : it.instance.skip
const unixNoLLMServer = process.platform !== "win32" ? noLLMServer.instance : noLLMServer.instance.skip

// Config that registers a custom "test" provider with a "test-model" model
// so provider model lookup succeeds inside the loop.
const cfg = {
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
        baseURL: "http://localhost:1/v1",
      },
    },
  },
}

function providerCfg(url: string) {
  return {
    ...cfg,
    provider: {
      ...cfg.provider,
      test: {
        ...cfg.provider.test,
        options: {
          ...cfg.provider.test.options,
          baseURL: url,
        },
      },
    },
  }
}

const writeText = Effect.fn("test.writeText")(function* (file: string, text: string) {
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(file, text)
})

const writeConfig = Effect.fn("test.writeConfig")(function* (dir: string, config: Partial<ConfigV1.Info>) {
  yield* writeText(
    path.join(dir, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...config }),
  )
})

const useServerConfig = Effect.fn("test.useServerConfig")(function* (config: (url: string) => Partial<ConfigV1.Info>) {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  yield* writeConfig(dir, config(llm.url))
  return { dir, llm }
})


// /rebuild is a manual checkpoint rebuild (src/session/prompt.ts REBUILD branch).
// It must never submit a model request, never fabricate a turn and never compact
// as a fallback; the outcome is reported on the last user message.
const requestText = (body: Record<string, unknown>) => {
  const messages = (body["messages"] as { role: string; content: unknown }[] | undefined) ?? []
  return messages.map((m) => ({
    role: m.role,
    text: typeof m.content === "string" ? m.content : JSON.stringify(m.content),
  }))
}
const notices = (msgs: { parts: SessionV1.Part[] }[]) =>
  msgs.flatMap((m) => m.parts).filter((p): p is SessionV1.TextPart => p.type === "text" && p.synthetic === true && p.ignored === true)
const rebuildRecords = (msgs: { parts: SessionV1.Part[] }[]) =>
  msgs.flatMap((m) => m.parts).filter(
    (p): p is SessionV1.TextPart & { metadata: { rebuild: { outcome: string } } } =>
      p.type === "text" && (p as any).metadata?.rebuild !== undefined,
  )

describe("/rebuild", () => {
  it.instance(
    "rebuilds from an existing checkpoint without a model turn",
    () =>
      Effect.gen(function* () {
        resetCP()
        cp.has = true
        cp.boundary = MessageID.make("msg_boundary")
        cp.insert = true
        cp.render = "summary of earlier work"
        const { llm } = yield* useServerConfig(providerCfg)
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "rebuild" })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [{ type: "text", text: "hello" }],
          noReply: true,
        } as never)
        const before = yield* sessions.messages({ sessionID: chat.id, agentID: "main" })
        const requests = (yield* llm.inputs).length
        const result = yield* prompt.command({
          sessionID: chat.id,
          command: "rebuild",
          arguments: "",
          agent: "build",
        } as never)
        const after = yield* sessions.messages({ sessionID: chat.id, agentID: "main" })

        expect(result.info.role).toBe("user")
        expect(cp.inserted).toBe(1)
        expect(cp.started).toBe(0)
        // The loop filters the main stream; a boundary tagged with another
        // agent id is invisible and the next request keeps the whole prefix.
        expect(cp.lastInsert?.agentID).toBe("main")
        expect((yield* llm.inputs).length).toBe(requests)
        expect(after.length).toBe(before.length)
        expect(after.some((m) => m.info.role === "assistant")).toBe(false)
        const records = rebuildRecords(after)
        expect(records).toHaveLength(1)
        expect((records[0] as any).metadata.rebuild.outcome).toBe("rebuilt")
      }),
    30_000,
  )

  it.instance(
    "reports a writer that is still running and writes no model turn",
    () =>
      Effect.gen(function* () {
        resetCP()
        cp.running = [false, true]
        const { llm } = yield* useServerConfig(providerCfg)
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "rebuild running" })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [{ type: "text", text: "hello" }],
          noReply: true,
        } as never)
        const requests = (yield* llm.inputs).length
        yield* prompt.command({
          sessionID: chat.id,
          command: "rebuild",
          arguments: "",
          agent: "build",
        } as never)
        const after = yield* sessions.messages({ sessionID: chat.id, agentID: "main" })

        expect(notices(after).some((p) => p.text.includes("still running"))).toBe(true)
        expect((yield* llm.inputs).length).toBe(requests)
        const records = rebuildRecords(after)
        expect(records).toHaveLength(1)
        expect((records[0] as any).metadata.rebuild.outcome).toBe("writer-running")
      }),
    30_000,
  )

  it.instance(
    "reports a refused boundary insert and does not compact",
    () =>
      Effect.gen(function* () {
        resetCP()
        cp.has = true
        cp.boundary = MessageID.make("msg_boundary")
        cp.insert = false
        cp.render = "summary of earlier work"
        const { llm } = yield* useServerConfig(providerCfg)
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "rebuild insert failed" })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [{ type: "text", text: "hello" }],
          noReply: true,
        } as never)
        yield* prompt.command({
          sessionID: chat.id,
          command: "rebuild",
          arguments: "",
          agent: "build",
        } as never)
        const after = yield* sessions.messages({ sessionID: chat.id, agentID: "main" })

        expect(notices(after).some((p) => p.text.includes("could not be inserted"))).toBe(true)
        const records = rebuildRecords(after)
        expect(records).toHaveLength(1)
        expect((records[0] as any).metadata.rebuild.outcome).toBe("insert-failed")
        expect(after.some((m) => m.parts.some((p) => p.type === "compaction"))).toBe(false)
        expect((yield* llm.inputs).length).toBe(0)
      }),
    30_000,
  )

  it.instance(
    "reports memory writing off instead of submitting an empty prompt",
    () =>
      Effect.gen(function* () {
        resetCP()
        const { llm } = yield* useServerConfig((url) => ({
          ...providerCfg(url),
          memory: { disable_write: true },
        }))
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "rebuild memory off" })
        yield* prompt.prompt({
          sessionID: chat.id,
          agent: "build",
          parts: [{ type: "text", text: "hello" }],
          noReply: true,
        } as never)
        const requests = (yield* llm.inputs).length
        yield* prompt.command({
          sessionID: chat.id,
          command: "rebuild",
          arguments: "",
          agent: "build",
        } as never)
        const after = yield* sessions.messages({ sessionID: chat.id, agentID: "main" })

        expect(notices(after).some((p) => p.text.includes("Memory writing is off"))).toBe(true)
        const records = rebuildRecords(after)
        expect(records).toHaveLength(1)
        expect((records[0] as any).metadata.rebuild.outcome).toBe("memory-write-off")
        expect((yield* llm.inputs).length).toBe(requests)
      }),
    30_000,
  )

  it.instance(
    "fails on a session with no messages instead of returning undefined",
    () =>
      Effect.gen(function* () {
        resetCP()
        const { llm } = yield* useServerConfig(providerCfg)
        const prompt = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "rebuild empty" })
        const result = yield* prompt
          .command({ sessionID: chat.id, command: "rebuild", arguments: "", agent: "build" } as never)
          .pipe(Effect.exit)

        expect(Exit.isFailure(result)).toBe(true)
        expect((yield* llm.inputs).length).toBe(0)
      }),
    30_000,
  )
})
