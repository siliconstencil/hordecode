import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { Database as StorageDatabase } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { EventV2Bridge } from "@/event-v2-bridge"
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
import { LLM } from "../../src/session/llm"
import { MessageV2 } from "../../src/session/message-v2"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionCompaction } from "../../src/session/compaction"
import { SessionSummary } from "../../src/session/summary"
import { Instruction } from "../../src/session/instruction"
import { SessionProcessor } from "../../src/session/processor"
import { SessionPrompt, TITLE_TIMEOUT_MS, __setTitleTimeoutMsForTest } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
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
import { testEffect } from "../lib/effect"
import { httpError, reply, TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"

const noopBootstrapLayer = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
  }),
)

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

function makeMcp() {
  return Layer.succeed(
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
      startAuth: () => Effect.die("unexpected MCP auth"),
      authenticate: () => Effect.die("unexpected MCP auth"),
      finishAuth: () => Effect.die("unexpected MCP auth"),
      removeAuth: () => Effect.void,
      supportsOAuth: () => Effect.succeed(false),
      hasStoredTokens: () => Effect.succeed(false),
      getAuthStatus: () => Effect.succeed("not_authenticated" as const),
    }),
  )
}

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

const baseReplacements = [
  [SessionSummary.node, summary],
  [LSP.node, lsp],
  [MCP.node, makeMcp()],
  [RuntimeFlags.node, runtimeFlags],
  [Location.node, Location.boundNode(Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }))],
  [checkpointNode, checkpointStub],
  [pruneNode, pruneStub],
  [InstanceStore.bootstrapNode, noopBootstrapLayer],
] as const

function makeHttp() {
  const root = LayerNode.group([promptRoot, testLLMServerNode])
  return LayerNode.compile(root, baseReplacements)
}

const it = testEffect(makeHttp())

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
    require("path").join(dir, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...config }),
  )
})

const useServerConfig = Effect.fn("test.useServerConfig")(function* (config: (url: string) => Partial<ConfigV1.Info>) {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  yield* writeConfig(dir, config(llm.url))
  return { dir, llm }
})

// Test 1: title generation uses the session's own model via getModel, not getSmallModel.
// The TestLLMServer auto-handles title requests with "E2E Title", so we verify:
// (a) title was generated (not default), (b) 2 LLM hits (main + title),
// (c) the title request carries the session's model ID in the body.
it.instance("title generation uses session's own model, not getSmallModel fallback", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    // Queue one response for the main LLM call (title gets auto "E2E Title")
    yield* llm.push(reply().text("Hello! How can I help?").stop().item())

    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "help me debug this error" }],
    })

    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.info.role).toBe("assistant")

    // 2 LLM hits: main response + title generation
    const hits = yield* llm.hits
    expect(hits.length).toBe(2)

    // Session title was set (not default)
    const fresh = yield* sessions.get(chat.id).pipe(Effect.orDie)
    expect(Session.isDefaultTitle(fresh.title)).toBe(false)

    // The title LLM call (second hit) should carry the session's model ID
    const titleHit = hits[1]
    const body = titleHit.body as Record<string, unknown>
    expect(body.model).toBe("test-model")
  }),
)

// Test 2: title generation does NOT call provider.getSmallModel.
// The fix removes the getSmallModel call from the title function entirely.
// We verify this indirectly: the title function resolves the model via
// provider.getModel(input.providerID, input.modelID) and the LLM request
// carries the session's actual model, not a small/lite tier model.
// The model in the title request body proves the code path goes through
// getModel with the session's model, not getSmallModel.
it.instance("title generation does not use getSmallModel (uses getModel with session model)", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    // Queue main response
    yield* llm.push(reply().text("OK").stop().item())

    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })

    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.info.role).toBe("assistant")

    // Title was generated
    const fresh = yield* sessions.get(chat.id).pipe(Effect.orDie)
    expect(Session.isDefaultTitle(fresh.title)).toBe(false)

    // The title request's model field proves it used getModel(session providerID, session modelID),
    // not getSmallModel (which resolves through the "lite" tier / model_groups).
    // With no model_groups configured, getSmallModel would resolve via defaultModel(),
    // which returns recent[0] globally -- a different code path entirely.
    // The model field matching "test-model" (the session's configured model) proves
    // the new code path (getModel with session model) is exercised.
    const hits = yield* llm.hits
    const titleHit = hits[1] // second hit is the title request
    const body = titleHit.body as Record<string, unknown>
    expect(body.model).toBe("test-model")
  }),
)

// At most one title call in flight per session, an outer timeout, and a
// fallback to the session model when the configured title model cannot resolve.
it.instance("title generation does not retry a failed request through the SDK", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* llm.titleError(500, { error: { message: "title failed" } }, { "retry-after-ms": "0" })
    yield* llm.text("Hello! How can I help?")
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "help me debug this error" }],
    })
    yield* prompt.loop({ sessionID: chat.id })
    yield* Effect.sleep(300)
    const hits = yield* llm.hits
    const titleHits = hits.filter((hit) =>
      JSON.stringify(hit.body).includes("Generate a title for this conversation"),
    )
    expect(titleHits).toHaveLength(1)
    const fresh = yield* sessions.get(chat.id).pipe(Effect.orDie)
    expect(Session.isDefaultTitle(fresh.title)).toBe(true)
  }),
)

it.instance("title generation is single-flight per session while a title call hangs", () =>
  Effect.gen(function* () {
    // Bound the hung call well under the 5 s test timeout; the four steps finish
    // long before it, so single-flight is still what is observed.
    __setTitleTimeoutMsForTest(2_000)
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* llm.titleHang
    yield* llm.tool("glob", { pattern: "*.zzz" })
    yield* llm.tool("glob", { pattern: "*.zzz" })
    yield* llm.tool("glob", { pattern: "*.zzz" })
    yield* llm.text("done")
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "help me debug this error" }],
    })
    const result = yield* prompt.loop({ sessionID: chat.id })
    expect(result.info.role).toBe("assistant")
    const stats = yield* llm.titleStats
    const hits = yield* llm.hits
    const titleHits = hits.filter((hit) =>
      JSON.stringify(hit.body).includes("Generate a title for this conversation"),
    )
    expect(stats.maxActive).toBe(1)
    expect(titleHits).toHaveLength(1)
  }).pipe(Effect.ensuring(Effect.sync(() => __setTitleTimeoutMsForTest(TITLE_TIMEOUT_MS)))),
)

it.instance("a hung title call is abandoned by the outer timeout", () =>
  Effect.gen(function* () {
    __setTitleTimeoutMsForTest(60)
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* llm.titleHang
    yield* llm.text("done")
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "help me debug this error" }],
    })
    yield* prompt.loop({ sessionID: chat.id })
    yield* Effect.sleep(350)
    const stats = yield* llm.titleStats
    const hits = yield* llm.hits
    const titleHits = hits.filter((hit) =>
      JSON.stringify(hit.body).includes("Generate a title for this conversation"),
    )
    expect(titleHits).toHaveLength(1)
    expect(stats.active).toBe(0)
    const fresh = yield* sessions.get(chat.id).pipe(Effect.orDie)
    expect(Session.isDefaultTitle(fresh.title)).toBe(true)
  }).pipe(Effect.ensuring(Effect.sync(() => __setTitleTimeoutMsForTest(TITLE_TIMEOUT_MS)))),
)

it.instance("title generation falls back to the session model when the title agent model cannot resolve", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig((url) => ({
      ...providerCfg(url),
      agent: { title: { model: "test/missing-title-model" } },
    }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* llm.text("Hello! How can I help?")
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "help me debug this error" }],
    })
    yield* prompt.loop({ sessionID: chat.id })
    const fresh = yield* sessions.get(chat.id).pipe(Effect.orDie)
    expect(Session.isDefaultTitle(fresh.title)).toBe(false)
    const hits = yield* llm.hits
    const titleHit = hits.find((hit) => JSON.stringify(hit.body).includes("Generate a title for this conversation"))
    expect((titleHit?.body as Record<string, unknown> | undefined)?.model).toBe("test-model")
  }),
)

// A failed auto-dream run must not consume the interval: the run session
// starts under a running title, is renamed to the failed title on error, and
// the parent gets a visible notice instead of a log-only failure.
it.instance("a failed dream run leaves no success marker and emits a notice", () =>
  Effect.gen(function* () {
    const { __resetDebounceForTest, AUTO_DREAM_FAILED_TITLE, AUTO_DREAM_TITLE, AUTO_DREAM_RUNNING_TITLE } =
      yield* Effect.promise(() => import("@opencode-ai/core/session/auto-dream"))
    __resetDebounceForTest()
    const { llm } = yield* useServerConfig((url) => ({
      ...providerCfg(url),
      dream: { auto: true, interval_days: 0, session_interval: 0 },
    }))
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const events = yield* EventV2Bridge.Service
    const chat = yield* sessions.create({
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const before = new Set(
      StorageDatabase.use((db) => db.select({ id: SessionTable.id }).from(SessionTable).all()).map((row) => row.id),
    )
    let notice: string | undefined
    const unsub = yield* events.listen((event) => {
      if (event.type === Session.Event.Error.type) {
        const data = event.data as typeof Session.Event.Error.type extends never ? never : { error: unknown }
        const text = JSON.stringify(data.error)
        if (text.includes("Auto dream failed")) notice = text
      }
      return Effect.void
    })
    yield* Effect.addFinalizer(() => unsub)
    yield* llm.text("done")
    yield* llm.pushMatch(
      (hit) => JSON.stringify(hit.body).includes("Run one automatic dream memory consolidation pass"),
      httpError(400, { type: "error", error: { type: "invalid_request_error", message: "dream rejected" } }),
    )
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "finish this turn" }],
    })
    yield* prompt.loop({ sessionID: chat.id })
    // The dream runs in its own session in the background: seconds on a loaded machine.
    for (let i = 0; i < 750 && !notice; i++) {
      yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 20)))
    }
    expect(notice).toContain("Auto dream failed")
    // Files of one process share the database: a finished dream of an earlier file is not this run's marker.
    const titles = StorageDatabase.use((db) =>
      db.select({ id: SessionTable.id, title: SessionTable.title }).from(SessionTable).all(),
    ).flatMap((row) => (before.has(row.id) ? [] : [row.title]))
    expect(titles).toContain(AUTO_DREAM_FAILED_TITLE)
    expect(titles).not.toContain(AUTO_DREAM_TITLE)
    expect(titles).not.toContain(AUTO_DREAM_RUNNING_TITLE)
  }),
)
