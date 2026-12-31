import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { EventV2Bridge } from "@/event-v2-bridge"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import path from "path"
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
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRevert } from "../../src/session/revert"
import { SessionRunState } from "../../src/session/run-state"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import { SessionStatus } from "../../src/session/status"
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { reply, TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { SessionV2 } from "@opencode-ai/core/session"
import { SessionExecution } from "@opencode-ai/core/session/execution"
import { LocationServiceMap, locationServiceMapLayer } from "@opencode-ai/core/location-services"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { GlobalBus } from "@/bus/global"
import { CompactionGuard } from "../../src/session/compaction-guard"

const noopBootstrapLayer = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))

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
      getPrompt: () => Effect.die("unexpected MCP prompt request"),
      readResource: () => Effect.die("unexpected MCP resource read"),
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
  SessionV2.node,
  LocationServiceMap.node,
])

// Core config with memory.disable_write = true, so the overflow handler takes
// the fast deterministic "memory-write-off" path (no checkpoint writer wait).
// The flag now lives in ConfigV1.Info (see core/v1/config/config.ts memory
// struct), so it is set via useServerConfig in the test body instead of a
// service replacement.

const locationNode = Location.boundNode(
  Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }),
)

// Configurable so the provider-signalled compact test can assert the freshness
// guard's call-site token input without a real checkpoint writer.
const checkpointState = {
  hasCheckpoint: false,
  lastBoundary: undefined as MessageID | undefined,
  renderRebuildContext: "",
  insertCalls: 0,
  startCalls: 0,
}
const checkpointStub = Layer.succeed(
  SessionCheckpoint.Service,
  SessionCheckpoint.Service.of({
    hasCheckpoint: () => Effect.succeed(checkpointState.hasCheckpoint),
    lastBoundary: () => Effect.succeed(checkpointState.lastBoundary),
    insertRebuildBoundary: () =>
      Effect.sync(() => {
        checkpointState.insertCalls += 1
        return true
      }),
    isWriterRunning: () => Effect.succeed(false),
    tryStartCheckpointWriter: () =>
      Effect.sync(() => {
        checkpointState.startCalls += 1
        return "started" as const
      }),
    waitForWriter: () => Effect.succeed("success" as const),
    waitForWriterSettlement: () => Effect.succeed({ outcome: "no-writer" } as const),
    drainWriters: () => Effect.succeed({ drained: 0, timedOut: 0 }),
    hasMemoryOrTasks: () => Effect.succeed(false),
    loadLatest: () => Effect.succeed(undefined),
    loadCheckpoints: () => Effect.succeed([]),
    renderIndex: () => Effect.succeed(""),
    renderRebuildContext: () => Effect.succeed(checkpointState.renderRebuildContext),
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

function makeHttp(input?: { mcpInstructions?: MCP.ServerInstructions[] }) {
  const root = LayerNode.group([promptRoot, testLLMServerNode])
  const replacements = [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp(input?.mcpInstructions)],
    [RuntimeFlags.node, runtimeFlags],
    [LocationServiceMap.node, locationServiceMapLayer],
    [Location.node, locationNode],
    [SessionExecution.node, SessionExecution.noopLayer],
    [checkpointNode, checkpointStub],
    [pruneNode, pruneStub],
    [InstanceStore.bootstrapNode, noopBootstrapLayer],
  ] as const
  return LayerNode.compile(root, replacements)
}

const it = testEffect(makeHttp())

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

// With memory.disable_write = true, an overflow on the main
// agent must run the checkpoint-rebuild machinery (rebuildEnsuringCheckpoint),
// land on "memory-write-off", compact, AND inject the memory-write-off notice.
// Before the wiring this test fails: overflow compacted with no notice.
it.instance(
  "overflow with memory.disable_write: true compacts and injects the memory-write-off notice",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        // Force the test provider/model via the agent config (the pattern used
        // by prompt.test.ts); without it the test env's default model
        // (opencode/big-pickle) is used and TestLLMServer never sees a request.
        agent: {
          build: {
            model: "test/test-model",
          },
        },
        // max_context 30000 -> effective 30000, reserved 20000 -> usable 10000.
        // The real assistant reply (~23.8K total tokens) then overflows.
        compaction: { max_context: 30000 },
        // disable_write forces the fast deterministic "memory-write-off" path
        // of rebuildEnsuringCheckpoint (no checkpoint-writer wait).
        memory: { disable_write: true },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "Pinned" })

      // Admit three user inputs. The first LLM call returns a 51K-token
      // assistant reply; with max_context 30000 the usable budget is 10K, so
      // the next iteration overflows and fires the checkpoint-rebuild machinery.
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "first turn" }],
      })
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "second turn" }],
      })
      // Third admit: without it, both turns are consumed in ONE LLM call and
      // the loop ends with no post-assistant iteration for the overflow check.
      // With three, iteration 2 sees lastFinished (23.8K tokens) >= usable
      // (10K) and fires the checkpoint-rebuild machinery.
      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "third turn" }],
      })
      yield* llm.text("first reply", { usage: { input: 50000, output: 1000 } })

      yield* prompt.loop({ sessionID: chat.id }).pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.succeed("timeout" as const),
        }),
        Effect.match({
          onFailure: () => "failure" as const,
          onSuccess: () => "ok" as const,
        }),
      )
      const messages = yield* sessions.messages({ sessionID: chat.id })

      const hasCompaction = messages.some((message) =>
        message.parts.some((part) => part.type === "compaction"),
      )
      const hasNotice = messages.some((message) =>
        message.parts.some(
          (part) =>
            part.type === "text" &&
            typeof part.text === "string" &&
            part.text.includes("Memory writing is off"),
        ),
      )
      expect(hasNotice).toBe(true)
      expect(hasCompaction).toBe(true)
    }),
)

// Config-tag clash handling:
// (@opencode/Config exists in BOTH core and opencode, opencode wins at runtime)
// invalidated an earlier claim that cc_index was visible in production. This test
// proves the REAL parse chain: useServerConfig writes opencode.json, the opencode
// Config.Service.get() reads it through ConfigParse.schema(ConfigV1.Info) -- no
// mock. If cc_index comes back true, the V1 schema carries the field for real.
it.instance(
  "T4: memory.cc_index survives the real ConfigV1 parse chain (opencode config)",
  () =>
    Effect.gen(function* () {
      yield* useServerConfig((url) => ({
        ...providerCfg(url),
        memory: { cc_index: true, disable_write: true },
      }))
      const config = yield* Config.Service
      const info = yield* config.get()
      expect(info.memory?.cc_index).toBe(true)
      expect(info.memory?.disable_write).toBe(true)
    }),
)

// Provider-signalled compact passes the just-finished response's tokens to the
// freshness guard. With stale lastFinished tokens (42,950) the stale boundary
// fits and is reused; with the true 80,832 tokens it must start a writer.
it.instance(
  "provider-signalled compact starts a writer using the just-finished response tokens",
  () =>
    Effect.gen(function* () {
      checkpointState.hasCheckpoint = true
      checkpointState.lastBoundary = "msg_stale_boundary" as MessageID
      checkpointState.renderRebuildContext = "# Checkpoint\n\nR1 R4 only.\n"
      checkpointState.insertCalls = 0
      checkpointState.startCalls = 0
      const { dir, llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        provider: {
          ...providerCfg(url).provider,
          test: {
            ...providerCfg(url).provider.test,
            models: {
              "test-model": {
                ...providerCfg(url).provider.test.models["test-model"],
                limit: { context: 70000, output: 8000 },
              },
            },
          },
        },
        agent: {
          build: {
            model: "test/test-model",
          },
        },
        compaction: { reserved: 1000 },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "overflow rebuild" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "first turn" }],
      })
      // First response is below the 61,000 usable limit and continues via a
      // tool call; the second overflows and signals compact.
      yield* llm.push(
        reply()
          .tool("read", { filePath: path.join(dir, "opencode.json") })
          .usage({ input: 42000, output: 950 }),
      )
      yield* llm.push(
        reply()
          .text("done")
          .usage({ input: 80000, output: 832 })
          .stop(),
      )

      yield* prompt.loop({ sessionID: chat.id }).pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.succeed("timeout" as const),
        }),
        Effect.match({
          onFailure: () => "failure" as const,
          onSuccess: () => "ok" as const,
        }),
      )

      expect(checkpointState.startCalls).toBe(1)
      expect(checkpointState.insertCalls).toBe(0)
    }),
)

// Provider-signalled overflow from an HTTP error carries no usage, so
// handle.message.tokens is zero. Unknown post-overflow size must not be treated
// as zero tokens; the stale boundary must be rejected and a writer started.
it.instance(
  "provider-error overflow with zero usage starts a writer instead of reusing a stale checkpoint",
  () =>
    Effect.gen(function* () {
      checkpointState.hasCheckpoint = true
      checkpointState.lastBoundary = "msg_stale_boundary" as MessageID
      checkpointState.renderRebuildContext = "# Checkpoint\n\nR1 R4 only.\n"
      checkpointState.insertCalls = 0
      checkpointState.startCalls = 0
      const { llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        provider: {
          ...providerCfg(url).provider,
          test: {
            ...providerCfg(url).provider.test,
            models: {
              "test-model": {
                ...providerCfg(url).provider.test.models["test-model"],
                limit: { context: 70000, output: 8000 },
              },
            },
          },
        },
        agent: {
          build: {
            model: "test/test-model",
          },
        },
        compaction: { reserved: 1000, auto: true },
      }))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "overflow rebuild error" })

      yield* prompt.prompt({
        sessionID: chat.id,
        agent: "build",
        noReply: true,
        parts: [{ type: "text", text: "overflow me" }],
      })
      yield* llm.error(400, { type: "error", error: { code: "context_length_exceeded" } })

      yield* prompt.loop({ sessionID: chat.id }).pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () => Effect.succeed("timeout" as const),
        }),
        Effect.match({
          onFailure: () => "failure" as const,
          onSuccess: () => "ok" as const,
        }),
      )

      expect(checkpointState.startCalls).toBe(1)
      expect(checkpointState.insertCalls).toBe(0)
    }),
)

// A window too small for base prompt + tools. Every
// finished step already measures above usable, so overflow -> compaction repeats with no end.
// The mock window is 30000 (usable 10000); each tool step reports 50000 input tokens and each
// compaction summary succeeds, so the existing consecutive-compaction guard (which resets on any
// finished step) never fires. Bounded here by queueing 15 step+summary pairs.
it.instance(
  "overflow immediately after every compaction stops with a visible window-too-small error",
  () =>
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig((url) => ({
        ...providerCfg(url),
        agent: { build: { model: "test/test-model" } },
        compaction: { max_context: 30000 },
        memory: { disable_write: true },
      }))
      const failed: Array<Record<string, unknown>> = []
      const errors: string[] = []
      const listener = (event: { payload: { type: string; properties: Record<string, unknown> } }) => {
        if (event.payload.type === CompactionGuard.Failed.type) failed.push(event.payload.properties)
        if (event.payload.type === "session.error") errors.push(JSON.stringify(event.payload.properties))
      }
      GlobalBus.on("event", listener)
      yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listener)))
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const chat = yield* sessions.create({ title: "overflow loop" })
      yield* prompt.prompt({ sessionID: chat.id, agent: "build", noReply: true, parts: [{ type: "text", text: "go" }] })
      for (let i = 0; i < 15; i++) {
        yield* llm.push(
          reply()
            .tool("read", { filePath: path.join(dir, "opencode.json") })
            .usage({ input: 50000, output: 100 }),
        )
        yield* llm.text("summary", { usage: { input: 3000, output: 200 } })
      }
      yield* prompt.loop({ sessionID: chat.id }).pipe(
        Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.succeed("timeout" as const) }),
        Effect.ignore,
      )
      const calls = yield* llm.calls
      // Bounded: two compaction rounds (2 steps + 2 summaries) plus the step that trips the guard.
      expect(calls).toBeLessThanOrEqual(7)
      expect(failed.map((e) => e.reason)).toEqual(["window"])
      // D13: the limit comes from compaction.max_context (model window 100000), so the notice names it.
      expect(errors.some((e) => e.includes("compaction.max_context is 30000 tokens (model window 100000)"))).toBe(true)
      expect(errors.some((e) => e.includes("model's context window is too small"))).toBe(false)
    }),
)
