import { expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import path from "path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { SupervisorNode } from "@/effect/supervisor-node"
import { GoalNode, SupervisorRegistryNode } from "@/effect/shared-nodes"
import { AppNodeBuilderV1 } from "@/effect/app-node-builder-v1"
import { Agent as AgentSvc } from "../../src/agent/agent"
import { BackgroundJob } from "@/background/job"
import { Command } from "../../src/command"
import { Config } from "../../src/config/config"
import { LSP } from "../../src/lsp/lsp"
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
import { MessageV2 } from "@/session/message-v2"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { SessionCompaction } from "@/session/compaction"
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
import { httpError, reply, TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Goal } from "@opencode-ai/core/session/goal"
import { parseVerdict } from "@/session/goal-judge"
import { GlobalBus } from "@/bus/global"

// The /goal judge through the real prompt loop, LLM.stream and an HTTP server. The gate tests in core use a fake judge
// and missed that the real call was refused by the provider. Same wiring as test/session/dsml-stream-heal.test.ts.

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
      startAuth: () => Effect.die("unexpected MCP auth in goal judge tests"),
      authenticate: () => Effect.die("unexpected MCP auth in goal judge tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in goal judge tests"),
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

const useServerConfig = Effect.fn("goal-judge.useServerConfig")(function* (extra: Record<string, unknown> = {}) {
  const { directory: dir } = yield* TestInstance
  const llm = yield* TestLLMServer
  const fs = yield* FSUtil.Service
  yield* fs.writeWithDirs(
    path.join(dir, "opencode.json"),
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...cfg(llm.url), ...extra }),
  )
  return { dir, llm }
})

const allowAll = [{ permission: "*", pattern: "*", action: "allow" as const }]

const isJudge = (hit: { body: Record<string, unknown> }) => JSON.stringify(hit.body).includes("stop-condition hook")
const goalLayer = AppNodeBuilderV1.build(GoalNode)
const verdict = (value: Record<string, unknown>) => `Here it is:\n\`\`\`json\n${JSON.stringify(value)}\n\`\`\``

const start = Effect.fn("goal-judge.start")(function* (extra: Record<string, unknown> = {}) {
  const { llm } = yield* useServerConfig(extra)
  const prompt = yield* SessionPrompt.Service
  const sessions = yield* Session.Service
  const chat = yield* sessions.create({ title: "Goal", permission: allowAll })
  const goal = (condition: string) =>
    prompt.command({ sessionID: chat.id, command: "goal", arguments: condition, agent: "build" })
  const stored = () => Goal.Service.use((service) => service.get(chat.id as never)).pipe(Effect.provide(goalLayer))
  const judged = llm.hits.pipe(Effect.map((hits) => hits.filter(isJudge)))
  return { llm, prompt, sessions, chat, goal, stored, judged }
})

it.instance("an unmet goal re-enters, a met one ends, on the request path of the conversation", () =>
  Effect.gen(function* () {
    // `peer` is unknown to the second config loader; the judge used to fail on it.
    const run = yield* start({ peer: { enabled: false } })
    yield* run.llm.pushMatch(isJudge, reply().text(verdict({ ok: false, reason: "tests were not run" })).stop())
    yield* run.llm.pushMatch(isJudge, reply().text(verdict({ ok: true, reason: "tests ran" })).stop())
    yield* run.goal("the tests pass")

    const hits = yield* run.judged
    expect(hits).toHaveLength(2)
    expect(hits[0].headers["x-opencode-session"]).toBe(run.chat.id)
    const messages = hits[0].body.messages as { role: string; content: unknown }[]
    const system = messages.filter((m) => m.role === "system").map((m) => JSON.stringify(m.content))
    expect(system).toHaveLength(1)
    expect(system[0]).toContain("You are evaluating a stop-condition hook")
    // The second check sees the answer given after the first one.
    expect(JSON.stringify(hits[1].body)).toContain("tests were not run")
    const stored = (yield* MessageV2.filterCompactedEffect(run.chat.id))
      .flatMap((m) => m.parts)
      .flatMap((p) => (p.type === "text" && p.metadata?.goalCheck ? [p] : []))
    expect(stored.map((p) => p.text)).toEqual(["Goal check, not met: tests were not run", "Goal check, met: tests ran"])
    expect(stored.every((p) => p.ignored)).toBe(true)
    // The stored checks are for the user: no request repeats them.
    expect(JSON.stringify(hits.map((h) => h.body))).not.toContain("Goal check, ")
    expect(yield* run.stored()).toBeUndefined()
  }),
)

it.instance("a judge that fails stops the turn once and keeps the goal", () =>
  Effect.gen(function* () {
    const run = yield* start()
    yield* run.llm.pushMatch(
      isJudge,
      httpError(400, { error: { message: "Request is missing x-opencode-session" } }),
    )
    yield* run.goal("the tests pass")
    expect(yield* run.judged).toHaveLength(1)
    expect(yield* run.stored()).toEqual({ condition: "the tests pass", react: 0 })

    // The next turn is checked again.
    yield* run.llm.pushMatch(isJudge, reply().text(verdict({ ok: true, reason: "done" })).stop())
    yield* run.prompt.prompt({ sessionID: run.chat.id, agent: "build", parts: [{ type: "text", text: "go on" }] })
    expect(yield* run.judged).toHaveLength(2)
    expect(yield* run.stored()).toBeUndefined()
  }),
)

it.instance("an unreadable reply is asked once more, both calls are counted", () =>
  Effect.gen(function* () {
    const run = yield* start()
    const usage = { input: 10, output: 5 }
    yield* run.llm.pushMatch(isJudge, reply().text("I appended one line.").usage(usage).stop())
    yield* run.llm.pushMatch(isJudge, reply().text(verdict({ ok: true, reason: "done" })).usage(usage).stop())
    yield* run.goal("the tests pass")
    expect(yield* run.judged).toHaveLength(2)
    expect(yield* run.stored()).toBeUndefined()
    const checks = (yield* MessageV2.filterCompactedEffect(run.chat.id))
      .flatMap((m) => m.parts)
      .flatMap((p) => (p.type === "text" && p.metadata?.goalCheck ? [p.metadata.goalCheck] : []))
    expect(checks).toHaveLength(1)
    expect(checks[0]).toMatchObject({ usage: { tokens: { input: 20, output: 10 } } })
  }),
)

it.instance("a turn that ended in an error is not judged and the goal stays", () =>
  Effect.gen(function* () {
    const run = yield* start()
    yield* run.llm.error(400, { error: { message: "bad request" } })
    yield* run.goal("the tests pass")
    expect(yield* run.judged).toHaveLength(0)
    expect(yield* run.stored()).toEqual({ condition: "the tests pass", react: 0 })
  }),
)

it.instance("a stored goal is announced to a client that opens the session", () =>
  Effect.gen(function* () {
    const run = yield* start()
    const seen: unknown[] = []
    const listen = (event: { payload?: { type?: string; properties?: unknown } }) => {
      if (event.payload?.type === "session.goal") seen.push(event.payload.properties)
    }
    GlobalBus.on("event", listen)
    yield* Effect.addFinalizer(() => Effect.sync(() => GlobalBus.off("event", listen)))
    yield* run.prompt.announceGoal(run.chat.id)
    expect(seen).toHaveLength(0)
    yield* Goal.Service.use((service) => service.set(run.chat.id as never, "ship it")).pipe(Effect.provide(goalLayer))
    seen.length = 0
    yield* run.prompt.announceGoal(run.chat.id)
    yield* Effect.sleep("50 millis")
    expect(seen).toEqual([{ sessionID: run.chat.id, goal: { condition: "ship it" } }])
  }),
)

test("parseVerdict reads a wrapped verdict and nothing else", () => {
  expect(parseVerdict(verdict({ ok: false, impossible: true, reason: "no" }))).toEqual({
    ok: false,
    impossible: true,
    reason: "no",
  })
  expect(parseVerdict("the goal is met")).toBeUndefined()
  expect(parseVerdict('{"ok": "yes", "reason": "x"}')).toBeUndefined()
  expect(parseVerdict('{"ok": true')).toBeUndefined()
  // Quotes of the transcript left unescaped, and braces in the prose before the object.
  expect(parseVerdict('In {this} turn: {"ok": false, "reason": "the file has "ONE" only"}')).toEqual({
    ok: false,
    reason: 'the file has "ONE" only',
  })
  expect(parseVerdict('{"ok": false, "impossible": true, "reason": "a "b" c"}')?.impossible).toBe(true)
  // Two different answers are no answer.
  expect(parseVerdict('{"ok": false, "reason": "a"} or {"ok": true, "reason": "b"}')).toBeUndefined()
})
