// Turn harness copied from test/session/dsml-retry-turn.test.ts so this file does not depend on its helpers.
import { spyOn, expect } from "bun:test"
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
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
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
import { reply, TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"

// Fake-LLM turn harness: the same wiring as test/session/task-gate-turn.test.ts (itself a copy of
// test/session/prompt.test.ts), so this file does not depend on that suite's private helpers.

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
      startAuth: () => Effect.die("unexpected MCP auth in tool release tests"),
      authenticate: () => Effect.die("unexpected MCP auth in tool release tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in tool release tests"),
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

const useServerConfig = Effect.fn("tool-release.useServerConfig")(function* (
  extra: Record<string, unknown> | ((url: string) => Record<string, unknown>) = {},
) {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(
    path.join(dir, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...cfg(llm.url), ...(typeof extra === "function" ? extra(llm.url) : extra) }),
  )
  return { dir, llm }
})

const allowAll = [{ permission: "*", pattern: "*", action: "allow" as const }]

const turn = Effect.fn("tool-release.turn")(function* (finish: "length" | "contentFilter" | "toolCalls") {
  const { dir, llm } = yield* useServerConfig()
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "tool release", permission: allowAll })
  const file = path.join(dir, "written.txt")
  const call = reply().tool("write", { filePath: file, content: "x" })
  yield* llm.push(finish === "length" ? call.length() : finish === "contentFilter" ? call.contentFilter() : call)
  yield* llm.text("done")

  yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

  const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
  return {
    written: yield* Effect.promise(() => Bun.file(file).exists()),
    calls: yield* llm.calls,
    tools: msgs.flatMap((m) => m.parts).flatMap((p) => (p.type === "tool" ? [p] : [])),
    errors: msgs.flatMap((m) => (m.info.role === "assistant" && m.info.error ? [m.info.error.name] : [])),
  }
})

it.instance("a tool call in a reply cut off at the output limit is not run, and the turn continues", () =>
  Effect.gen(function* () {
    const result = yield* turn("length")
    expect(result.written).toBe(false)
    expect(result.tools.map((p) => p.state.status)).toEqual(["error"])
    expect(result.calls).toBe(2)
    expect(result.errors).toEqual([])
  }),
)

it.instance("a tool call in a refused reply is not run", () =>
  Effect.gen(function* () {
    const result = yield* turn("contentFilter")
    expect(result.written).toBe(false)
    expect(result.calls).toBe(1)
    expect(result.errors).toEqual(["ContentFilterError"])
  }),
)

it.instance("a tool call in a normal tool-calls reply is run once", () =>
  Effect.gen(function* () {
    const result = yield* turn("toolCalls")
    expect(result.written).toBe(true)
    expect(result.tools.map((p) => p.state.status)).toEqual(["completed"])
    expect(result.calls).toBe(2)
  }),
)

const unfinished = Effect.fn("tool-release.unfinished")(function* (calls: number, requireFinishReason?: boolean) {
  const { dir, llm } = yield* useServerConfig(
    requireFinishReason === undefined
      ? {}
      : (url: string) => {
          const provider = cfg(url).provider!.test!
          return { provider: { test: { ...provider, options: { ...provider.options, requireFinishReason } } } }
        },
  )
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "tool release", permission: allowAll })
  const file = path.join(dir, "count.txt")
  const call = reply().tool("bash", { command: `echo a >> "${file}"`, description: "count" })
  if (calls === 2) call.tool("bash", { command: "true", description: "second" }, 1)
  yield* llm.push(call.noFinish())
  yield* llm.text("done")

  yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

  const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
  return {
    runs: yield* Effect.promise(async () =>
      (await Bun.file(file).exists()) ? (await Bun.file(file).text()).trim().split("\n").length : 0,
    ),
    calls: yield* llm.calls,
    bodies: yield* llm.inputs,
    tools: msgs.flatMap((m) => m.parts).flatMap((p) => (p.type === "tool" ? [p.state.status] : [])),
    errors: msgs.flatMap((m) => (m.info.role === "assistant" && m.info.error ? [m.info.error.name] : [])),
  }
})

it.instance("a call in a reply with no finish_reason is never run and the request is retried", () =>
  Effect.gen(function* () {
    const result = yield* unfinished(1)
    expect(result.runs).toBe(0)
    expect(result.calls).toBe(2)
    expect(result.tools).toEqual([])
  }),
)

it.instance("none of several calls in a reply with no finish_reason is run", () =>
  Effect.gen(function* () {
    const result = yield* unfinished(2)
    expect(result.runs).toBe(0)
  }),
)

it.instance("requireFinishReason false runs the call and is not sent to the provider", () =>
  Effect.gen(function* () {
    const result = yield* unfinished(1, false)
    expect(result.runs).toBe(1)
    expect(JSON.stringify(result.bodies)).not.toContain("requireFinishReason")
  }),
)

it.instance("a turn writes nothing to the console: it would land on top of the full screen", () =>
  Effect.gen(function* () {
    const spies = [spyOn(console, "warn"), spyOn(console, "info")]
    yield* Effect.addFinalizer(() => Effect.sync(() => spies.forEach((spy) => spy.mockRestore())))
    yield* unfinished(1, false)
    const lines = spies.flatMap((spy) => spy.mock.calls.map(String))
    expect(lines.filter((line) => line.includes("AI SDK"))).toEqual([])
  }),
)

const DSML = [
  "<｜｜DSML｜｜tool_calls>",
  '<｜｜DSML｜｜invoke name="bash">',
  '<｜｜DSML｜｜parameter name="command" string="true">echo a >> "FILE"</｜｜DSML｜｜parameter>',
  '<｜｜DSML｜｜parameter name="description" string="true">count</｜｜DSML｜｜parameter>',
  "</｜｜DSML｜｜invoke>",
  "</｜｜DSML｜｜tool_calls>",
].join("\n")

const healed = Effect.fn("tool-release.healed")(function* (finish: "length" | "none" | "stop") {
  const { dir, llm } = yield* useServerConfig()
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "tool release", permission: allowAll })
  const file = path.join(dir, "healed.txt")
  const text = reply().text(DSML.replace("FILE", file))
  yield* llm.push(finish === "length" ? text.length() : finish === "none" ? text.noFinish() : text.stop())
  yield* llm.text("done")
  yield* llm.text("done")

  yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })
  return yield* Effect.promise(() => Bun.file(file).exists())
})

for (const [finish, runs] of [["stop", true], ["length", false], ["none", false]] as const)
  it.instance(`a healed DSML call in a reply ending with ${finish} ${runs ? "runs" : "does not run"}`, () =>
    Effect.gen(function* () {
      expect(yield* healed(finish)).toBe(runs)
    }),
  )

it.instance("text, then a call, then no finish_reason: nothing runs and the turn does not hang", () =>
  Effect.gen(function* () {
    const { dir, llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "tool release", permission: allowAll })
    const file = path.join(dir, "text.txt")
    yield* llm.push(reply().text("looking").tool("write", { filePath: file, content: "x" }).noFinish())
    yield* llm.text("done")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })
    const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
    const tools = msgs.flatMap((m) => m.parts).flatMap((p) => (p.type === "tool" ? [p.state.status] : []))
    const errors = msgs.flatMap((m) => (m.info.role === "assistant" && m.info.error ? [m.info.error] : []))
    expect(yield* Effect.promise(() => Bun.file(file).exists())).toBe(false)
    expect(tools.filter((status) => status === "pending" || status === "running")).toEqual([])
  }),
)
