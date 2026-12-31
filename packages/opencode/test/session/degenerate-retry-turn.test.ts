import { expect, setDefaultTimeout } from "bun:test"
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
import { SessionRevert } from "../../src/session/revert"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionRunState } from "../../src/session/run-state"
import { SessionStatus } from "../../src/session/status"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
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
import { TestLLMServer, reply } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"

setDefaultTimeout(20_000)

// F4 fake-LLM turn harness: same wiring as test/session/dsml-retry-turn.test.ts, trimmed to the
// degenerate-end cases.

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
      startAuth: () => Effect.die("unexpected MCP auth in dsml retry tests"),
      authenticate: () => Effect.die("unexpected MCP auth in dsml retry tests"),
      finishAuth: () => Effect.die("unexpected MCP auth in dsml retry tests"),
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

const useServerConfig = Effect.fn("degenerate-retry.useServerConfig")(function* (extra: Record<string, unknown> = {}) {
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

const isCatalogReminder = (part: { metadata?: unknown }) =>
  (part.metadata as { skillReminder?: unknown } | undefined)?.skillReminder !== undefined

const reminders = Effect.fn("degenerate-retry.reminders")(function* (sessionID: SessionID) {
  const msgs = yield* MessageV2.filterCompactedEffect(sessionID)
  return msgs
    .filter((m) => m.info.role === "user")
    .flatMap((m) => m.parts)
    .filter(
      (p) =>
        p.type === "text" &&
        p.synthetic === true &&
        !isCatalogReminder(p) &&
        (p.text.includes("tool call") || p.text.includes("repeating") || p.text.includes("no usable answer")),
    )
})

const userSyntheticText = Effect.fn("degenerate-retry.userSyntheticText")(function* (sessionID: SessionID) {
  const msgs = yield* MessageV2.filterCompactedEffect(sessionID)
  return msgs
    .filter((m) => m.info.role === "user")
    .flatMap((m) => m.parts)
    .filter((p) => p.type === "text" && p.synthetic === true && !isCatalogReminder(p))
    .map((p) => (p as { text: string }).text)
})

const assistantErrors = Effect.fn("degenerate-retry.assistantErrors")(function* (sessionID: SessionID) {
  const msgs = yield* MessageV2.filterCompactedEffect(sessionID)
  return msgs.flatMap((m) => (m.info.role === "assistant" && m.info.error ? [m.info.error] : []))
})


const degenerateParts = Effect.fn("degenerate-retry.parts")(function* (sessionID: SessionID) {
  const msgs = yield* MessageV2.filterCompactedEffect(sessionID)
  return msgs
    .flatMap((m) => m.parts)
    .filter(
      (p) =>
        p.type === "text" &&
        p.ignored === true &&
        (p.metadata as { degenerate?: unknown } | undefined)?.degenerate !== undefined,
    )
})

const REPEAT = "hmm: ".repeat(600)

const modelRef = { providerID: ProviderV2.ID.make("test"), modelID: ModelV2.ID.make("test-model") }

const seedUserMessage = Effect.fn("degenerate-retry.seedUserMessage")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const user = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent: "build",
    model: modelRef,
    time: { created: Date.now() },
  })
  yield* sessions.updatePart({ id: PartID.ascending(), messageID: user.id, sessionID, type: "text", text: "hello" })
  return user
})

const seedThinkOnlyTurn = Effect.fn("degenerate-retry.seedThinkOnlyTurn")(function* (sessionID: SessionID) {
  const sessions = yield* Session.Service
  const user = yield* seedUserMessage(sessionID)
  const assistant = yield* sessions.updateMessage({
    id: MessageID.ascending(),
    role: "assistant",
    parentID: user.id,
    sessionID,
    mode: "build",
    agent: "build",
    cost: 0,
    path: { cwd: process.cwd(), root: process.cwd() },
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: modelRef.modelID,
    providerID: modelRef.providerID,
    time: { created: Date.now(), completed: Date.now() },
    finish: "stop",
  })
  yield* sessions.updatePart({
    id: PartID.ascending(),
    messageID: assistant.id,
    sessionID,
    type: "reasoning",
    text: "I will not answer.",
    time: { start: Date.now() },
  })
  return { user, assistant }
})

it.instance("field shape: a fragment stop is retried once and its payload is not replayed", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "degenerate retry", permission: allowAll })

    yield* llm.reason("The edit is nearly complete; check the closing tag next.", { text: "</oldString>" })
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    const inputs = yield* llm.inputs
    const second = JSON.stringify((inputs[1] as { messages?: unknown }).messages)
    expect(second).not.toContain("hmm: hmm: hmm:")
    expect(second).not.toContain("</oldString>")
    expect(yield* reminders(chat.id)).toHaveLength(1)
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("lost")
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("tool call")
    expect(yield* degenerateParts(chat.id)).toHaveLength(1)
    // Stored history keeps what the user sees; only the replay copy drops it.
    const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
    expect(
      msgs.some((m) => m.parts.some((p) => p.type === "reasoning" && p.text.includes("closing tag"))),
    ).toBe(true)
    expect(msgs.some((m) => m.parts.some((p) => p.type === "text" && p.text.includes("</oldString>")))).toBe(true)
    const last = msgs.findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Done."))).toBe(true)
  }),
)

it.instance("a second degenerate end in the same turn is not retried", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "degenerate cap", permission: allowAll })

    yield* llm.reason(REPEAT, { text: "</oldString>" })
    yield* llm.reason(REPEAT, { text: "</oldString>" })

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    expect(yield* reminders(chat.id)).toHaveLength(1)
    expect(yield* degenerateParts(chat.id)).toHaveLength(1)
  }),
)

it.instance("a normal short ending is not retried", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "degenerate normal", permission: allowAll })

    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(1)
    expect(yield* reminders(chat.id)).toHaveLength(0)
    expect(yield* degenerateParts(chat.id)).toHaveLength(0)
  }),
)


it.instance("a repetition stop's long payload text is not replayed either", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "degenerate long", permission: allowAll })
    const marker = "const marker = 42"
    const payload = marker + "\n" + "x".repeat(60)

    // Text first so it is stored; the repeated reasoning follows and cuts the stream.
    yield* llm.push(reply().text(payload).reason(REPEAT).stop())
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    const inputs = yield* llm.inputs
    expect(JSON.stringify((inputs[1] as { messages?: unknown }).messages)).not.toContain(marker)
    const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
    expect(msgs.some((m) => m.parts.some((p) => p.type === "text" && p.text.includes(marker)))).toBe(true)
  }),
)

it.instance("the retry keeps the supervisor agentID and allowlist", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service
    const chat = yield* sessions.create({ title: "degenerate worker", permission: allowAll })
    yield* registry.register({
      sessionID: chat.id,
      supervisorID: "worker",
      mode: "subagent",
      parentSupervisorID: "main",
      agent: "build",
      description: "degenerate retry allowlist",
      contextMode: "none",
      contextWatermark: undefined,
      background: false,
      lifecycle: "persistent",
      tools: ["grep"],
    })

    yield* llm.reason(REPEAT, { text: "</oldString>" })
    yield* llm.text("Done.")

    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      agentID: "worker",
      parts: [{ type: "text", text: "hello" }],
    })

    expect(yield* llm.calls).toBe(2)
    expect(yield* llm.calls).toBe(2)
    const msgs = yield* MessageV2.filterCompactedEffect(chat.id, { agentID: "worker" })
    const reentry = msgs.findLast((m) => m.info.role === "user")
    expect(reentry?.info.role === "user" ? reentry.info.agentID : undefined).toBe("worker")
    const last = msgs.findLast((m) => m.info.role === "assistant")
    expect(last?.info.role === "assistant" ? last.info.agentID : undefined).toBe("worker")
  }),
)


it.instance("a stream that degenerates is cut before its end and retried once", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "repetition cut", permission: allowAll })

    const flow = reply()
    for (let i = 0; i < 40; i++) flow.reason("hmm: ".repeat(8))
    yield* llm.push(flow.stop())
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
    const reasoning = msgs
      .flatMap((m) => m.parts)
      .filter((p) => p.type === "reasoning")
      .reduce((n, p) => n + (p as { text: string }).text.length, 0)
    // The full stream is 40 x 8 x 5 = 1600 chars; the cut keeps well under half.
    expect(reasoning).toBeLessThan(800)
    expect(yield* degenerateParts(chat.id)).toHaveLength(1)
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("repeating")
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("cut")
    const last = msgs.findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Done."))).toBe(true)
  }),
)

// F4c (open 2): the text-delta path had no stream-level cut test; only reasoning was covered.
it.instance("a repeating text stream (not reasoning) is cut early", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "text cut", permission: allowAll })

    const flow = reply()
    for (let i = 0; i < 400; i++) flow.text("hmm: ")
    yield* llm.push(flow.stop())
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
    const text = msgs
      .flatMap((m) => m.parts)
      .filter((p) => p.type === "text" && !p.ignored && !p.synthetic)
      .reduce((n, p) => n + (p as { text: string }).text.length, 0)
    // The full stream is 2000 chars; the cut keeps well under half.
    expect(text).toBeLessThan(1000)
    expect(yield* degenerateParts(chat.id)).toHaveLength(1)
    const last = msgs.findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Done."))).toBe(true)
  }),
)

// F4c: a cut step used to end without a step-finish, so its tokens/cost and the turn totals lost it.
it.instance("a cut step records its step-finish and the turn totals add up", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "cut accounting", permission: allowAll })

    const flow = reply()
    for (let i = 0; i < 40; i++) flow.reason("hmm: ".repeat(8))
    yield* llm.push(flow.stop())
    yield* llm.text("Done.", { usage: { input: 10, output: 5 } })

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    const msgs = yield* MessageV2.filterCompactedEffect(chat.id)
    const assistants = msgs.filter((m) => m.info.role === "assistant")
    const cut = assistants[0]
    const finishes = cut.parts.filter((p) => p.type === "step-finish")
    expect(finishes).toHaveLength(1)
    const finish = finishes[0] as { tokens: { input: number; output: number }; cost: number }
    expect(typeof finish.cost).toBe("number")
    expect(typeof finish.tokens.input).toBe("number")
    expect(typeof finish.tokens.output).toBe("number")
    // The provider reported no usage before the cut, so the synthesized finish records what is known: zero.
    expect(finish.tokens.output).toBe(0)
    const info = cut.info as { cost?: number; tokens?: { input?: number; output?: number } }
    expect(typeof info.cost).toBe("number")
    expect(typeof info.tokens?.input).toBe("number")
    const sumFinish = assistants
      .flatMap((m) => m.parts)
      .filter((p) => p.type === "step-finish")
      .reduce((n, p) => n + (p as { tokens: { output: number } }).tokens.output, 0)
    const sumMessage = assistants.reduce((n, m) => n + ((m.info as { tokens?: { output?: number } }).tokens?.output ?? 0), 0)
    expect(sumFinish).toBe(sumMessage)
    expect(sumMessage).toBe(5)
  }),
)

it.instance("a second degenerate stream ends the turn at the cap", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "repetition cut cap", permission: allowAll })

    for (let round = 0; round < 2; round++) {
      const flow = reply()
      for (let i = 0; i < 40; i++) flow.reason("hmm: ".repeat(8))
      yield* llm.push(flow.stop())
    }

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    expect(yield* degenerateParts(chat.id)).toHaveLength(1)
  }),
)

const B = "\uFF5C\uFF5C"
const D = `${B}DSML${B}`
const dsmlCall = [
  `<${D} calls>`,
  `tool call follows`,
  `<${D} invoke name="read">`,
  `<${D} parameter name="filePath" string="true">/x/y.rs</${D} parameter>`,
  `</${D} invoke>`,
  `</${D} calls>`,
].join("\n")

it.instance("an empty stop is retried once with a usable-answer reminder", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "empty retry", permission: allowAll })

    yield* llm.push(reply().stop())
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    expect(yield* reminders(chat.id)).toHaveLength(1)
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("no usable answer")
    const last = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Done."))).toBe(true)
  }),
)

it.instance("a reasoning-only stop is retried once with a usable-answer reminder", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "think-only retry", permission: allowAll })

    yield* llm.reason("I should answer but produced no text.")
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    expect(yield* reminders(chat.id)).toHaveLength(1)
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("no usable answer")
  }),
)

// C4b: a wake must not retry a turn that already finished before this loop call.
it.instance("a think-only turn that finished before loop() is not retried", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "pre-existing think-only", permission: allowAll })
    const { assistant } = yield* seedThinkOnlyTurn(chat.id)

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect(result.info.id).toBe(assistant.id)
    expect(yield* llm.calls).toBe(0)
    expect(yield* reminders(chat.id)).toHaveLength(0)
    expect(yield* degenerateParts(chat.id)).toHaveLength(0)
  }),
)

// C4b: the retry still fires for a step this same loop call produced.
it.instance("loop() retries a fresh think-only step exactly once", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "fresh think-only in loop", permission: allowAll })
    yield* seedUserMessage(chat.id)

    yield* llm.reason("I should answer but produced no text.")
    yield* llm.text("Done.")

    const result = yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.calls).toBe(2)
    expect(yield* reminders(chat.id)).toHaveLength(1)
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("no usable answer")
    const last = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Done."))).toBe(true)
    expect(result.info.role).toBe("assistant")
  }),
)

// A checkpoint-writer empty step must retry with its role reminder, not the generic
// user-facing answer nudge, and still bound at one retry.
it.instance("a checkpoint-writer empty step retries with the checkpoint reminder", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "checkpoint degenerate", permission: allowAll })
    const user = yield* sessions.updateMessage({
      id: MessageID.ascending(),
      role: "user",
      sessionID: chat.id,
      agent: "checkpoint-writer",
      model: modelRef,
      time: { created: Date.now() },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: user.id,
      sessionID: chat.id,
      type: "text",
      text: "write the checkpoint",
    })

    yield* llm.push(reply().stop())
    yield* llm.text("CHECKPOINT_COMPLETE")

    yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.calls).toBe(2)
    const text = (yield* userSyntheticText(chat.id)).at(-1) ?? ""
    expect(text).toContain("CHECKPOINT_COMPLETE")
    expect(text).not.toContain("Provide a final answer to the user")
  }),
)

it.instance("empty stops are bounded at three calls by the continuation limit", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "empty cap", permission: allowAll })

    yield* llm.push(reply().stop())
    yield* llm.push(reply().stop())
    yield* llm.push(reply().stop())

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(3)
    expect(yield* reminders(chat.id)).toHaveLength(2)
    const errors = yield* assistantErrors(chat.id)
    expect(errors).toHaveLength(1)
    expect(JSON.stringify(errors[0])).toContain("no usable answer")
  }),
)

// The checkpoint writer uses the same continuation limit, and every
// retry reminder keeps the checkpoint contract instead of the user-facing nudge.
it.instance("a checkpoint-writer empty loop is bounded and keeps the checkpoint reminder", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "checkpoint empty cap", permission: allowAll })
    const user = yield* sessions.updateMessage({
      id: MessageID.ascending(),
      role: "user",
      sessionID: chat.id,
      agent: "checkpoint-writer",
      model: modelRef,
      time: { created: Date.now() },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: user.id,
      sessionID: chat.id,
      type: "text",
      text: "write the checkpoint",
    })

    yield* llm.push(reply().stop())
    yield* llm.push(reply().stop())
    yield* llm.push(reply().stop())

    yield* prompt.loop({ sessionID: chat.id })

    expect(yield* llm.calls).toBe(3)
    const text = yield* userSyntheticText(chat.id)
    const checkpointReminders = text.filter((t) => t.includes("CHECKPOINT_COMPLETE"))
    expect(checkpointReminders).toHaveLength(2)
    expect(text.every((t) => !t.includes("Provide a final answer to the user"))).toBe(true)
    const errors = yield* assistantErrors(chat.id)
    expect(errors).toHaveLength(1)
    expect(JSON.stringify(errors[0])).toContain("no usable answer")
  }),
)

it.instance("a DSML reentry keeps the supervisor agentID", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service
    const chat = yield* sessions.create({ title: "DSML agentID", permission: allowAll })
    yield* registry.register({
      sessionID: chat.id,
      supervisorID: "worker",
      mode: "subagent",
      parentSupervisorID: "main",
      agent: "build",
      description: "dsml agentID",
      contextMode: "none",
      contextWatermark: undefined,
      background: false,
      lifecycle: "persistent",
      tools: ["grep"],
    })

    yield* llm.text(`Let me check.\n${dsmlCall}\n`)
    yield* llm.text("done")

    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      agentID: "worker",
      parts: [{ type: "text", text: "hello" }],
    })

    const msgs = yield* MessageV2.filterCompactedEffect(chat.id, { agentID: "worker" })
    const reentry = msgs.findLast((m) => m.info.role === "user")
    expect(reentry?.info.role === "user" ? reentry.info.agentID : undefined).toBe("worker")
  }),
)

it.instance("a finish-less empty stream is retried once with a usable-answer reminder", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "no-finish empty retry", permission: allowAll })

    yield* llm.push(reply().text(""))
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    expect(yield* reminders(chat.id)).toHaveLength(1)
    expect(((yield* reminders(chat.id))[0] as { text?: string }).text ?? "").toContain("no usable answer")
    const last = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Done."))).toBe(true)
  }),
)

it.instance("a finish-less stream with usable text is accepted without a retry", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "no-finish usable", permission: allowAll })

    yield* llm.push(reply().text("Here is the answer."))

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(1)
    expect(yield* reminders(chat.id)).toHaveLength(0)
    const last = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Here is the answer."))).toBe(true)
  }),
)

it.instance("the provider raw finish reason is persisted on the assistant message", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "raw finish", permission: allowAll })

    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    const last = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast((m) => m.info.role === "assistant")
    expect(last?.info.role === "assistant" ? last.info.rawFinish : undefined).toBe("stop")
  }),
)

it.instance("a finish-less reasoning-only stream is retried once", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "no-finish think only", permission: allowAll })

    yield* llm.push(reply().reason("thinking it through"))
    yield* llm.text("Done.")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    expect(yield* reminders(chat.id)).toHaveLength(1)
    const last = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("Done."))).toBe(true)
  }),
)

// Hordecode: SSE review fix - an output-length finish must still reach the continuation path.
it.instance("an output-length finish still continues the turn", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "output length continue", permission: allowAll })

    yield* llm.push(reply().text("partial answer").length())
    yield* llm.text("continued answer")

    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "hello" }] })

    expect(yield* llm.calls).toBe(2)
    expect(JSON.stringify((yield* llm.inputs)[1])).toContain("hit the model output token limit")
    const last = (yield* MessageV2.filterCompactedEffect(chat.id)).findLast((m) => m.info.role === "assistant")
    expect(last?.parts.some((p) => p.type === "text" && p.text.includes("continued answer"))).toBe(true)
  }),
)

// A model spent its whole output limit on thinking, was told to "continue from the exact point" and
// worked on an invented task from there.
it.instance("an answer cut off while thinking gets the user's request again, not 'continue where it stopped'", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "cut while thinking", permission: allowAll })

    yield* llm.push(reply().reason("thinking without an end").length())
    yield* llm.text("Done.")
    yield* prompt.prompt({
      sessionID: chat.id,
      agent: "build",
      parts: [{ type: "text", text: "count the rows of table seven" }],
    })

    expect(yield* llm.calls).toBe(2)
    const sent = (yield* userSyntheticText(chat.id)).filter((text) => text.includes("output limit") || text.includes("token limit"))
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain("count the rows of table seven")
    expect(sent[0]).not.toContain("exact point where it stopped")
  }),
)

it.instance("an answer cut off in its text still continues where it stopped", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig()
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const chat = yield* sessions.create({ title: "cut in the text", permission: allowAll })

    yield* llm.push(reply().text("The first half of a long answer about the").length())
    yield* llm.text("Done.")
    yield* prompt.prompt({ sessionID: chat.id, agent: "build", parts: [{ type: "text", text: "write it" }] })

    expect(yield* llm.calls).toBe(2)
    expect((yield* userSyntheticText(chat.id)).filter((text) => text.includes("exact point where it stopped"))).toHaveLength(1)
  }),
)
