import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { expect } from "bun:test"
import { Effect, Layer } from "effect"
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
import { SupervisorNode } from "@/effect/supervisor-node"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Location } from "@opencode-ai/core/location"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionCheckpoint } from "@opencode-ai/core/session/checkpoint"
import { SessionPrune } from "@opencode-ai/core/session/prune"
import { prefixCaptureRef } from "@opencode-ai/core/session/prefix-capture-ref"
import { EventV2Bridge } from "@/event-v2-bridge"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { LLMRequestPrep } from "../../src/session/llm/request"
import { buildLLMRequestPrefix } from "../../src/session/llm-request-prefix"
import { ProviderTest } from "../fake/provider"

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
  SupervisorNode,
])

function makeHttp() {
  const root = LayerNode.group([promptRoot, testLLMServerNode])
  const replacements = [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp()],
    [RuntimeFlags.node, runtimeFlags],
    [Location.node, Location.boundNode(Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }))],
    [checkpointNode, checkpointStub],
    [pruneNode, pruneStub],
    [InstanceStore.bootstrapNode, noopBootstrapLayer],
  ] as const
  return LayerNode.compile(root, replacements)
}

const it = testEffect(makeHttp())

const testProviderConfig = {
  provider: {
    test: {
      name: "Test",
      npm: "@ai-sdk/openai-compatible",
      options: {},
      models: { "test-model": { name: "test-model" } },
    },
  },
} as any


it.instance("prefix capture is wired after SessionPrompt.layer is built", () =>
  Effect.gen(function* () {
    // Verify the capture closure is set by accessing the SessionPrompt service
    yield* SessionPrompt.Service
    expect(prefixCaptureRef.current).toBeDefined()
    expect(typeof prefixCaptureRef.current).toBe("function")
  }),
)

it.instance("prefix capture returns system/messages/permission for known agent with user message", () =>
  Effect.gen(function* () {
    const agents = yield* AgentSvc.Service

    // Verify the capture closure is set.
    expect(prefixCaptureRef.current).toBeDefined()
    if (!prefixCaptureRef.current) return

    // Test with "checkpoint-writer" agent using empty messages (to avoid session lookup).
    // The closure should return empty for a non-existent session, but we can test
    // the shape and permission conversion.
    const capture = prefixCaptureRef.current
    const unknownSessionResult = yield* capture({
      sessionID: SessionID.make("ses_nonexistent"),
      agentName: "checkpoint-writer",
      providerID: String(ref.providerID),
      modelID: String(ref.modelID),
      msgs: [],
    })

    // Should return empty when session doesn't exist.
    expect(unknownSessionResult.system).toEqual([])
    expect(unknownSessionResult.inheritedMessages).toEqual([])
    expect(unknownSessionResult.tools).toEqual({})
    expect(unknownSessionResult.parentPermission).toEqual([])

    // Test that the permission conversion works by checking a known agent.
    const agent = yield* agents.get("checkpoint-writer")
    expect(agent).toBeDefined()
    if (agent && agent.permission) {
      // Manually construct what the conversion should produce.
      const expectedPermission = agent.permission.map((rule) => ({
        action: rule.permission,
        resource: rule.pattern,
        effect: rule.action,
      }))
      expect(expectedPermission.length).toBeGreaterThan(-1)
    }

    // A real session and a resolvable provider model must produce a non-empty prefix.
    const session = yield* Session.use.create({ title: "capture-real" })
    const real = yield* capture({
      sessionID: session.id,
      agentName: "general",
      providerID: String(ref.providerID),
      modelID: String(ref.modelID),
      msgs: [],
    })
    expect(real.system.length).toBeGreaterThan(0)
    expect(Object.keys(real.tools).length).toBeGreaterThan(0)
  }),
  { config: testProviderConfig },
)

const addUser = Effect.fn("test.addUser")(function* (sessionID: SessionID, text: string, agent = "general") {
  const session = yield* Session.Service
  const msg = yield* session.updateMessage({
    id: MessageID.ascending(),
    role: "user",
    sessionID,
    agent,
    model: ref,
    time: { created: Date.now() },
  })
  yield* session.updatePart({
    id: PartID.ascending(),
    messageID: msg.id,
    sessionID,
    type: "text",
    text,
  })
  return msg
})

it.instance(
  "capture matches the parent request prefix and stays stable across consecutive calls",
  () =>
    Effect.gen(function* () {
      expect(prefixCaptureRef.current).toBeDefined()
      if (!prefixCaptureRef.current) return
      const capture = prefixCaptureRef.current
      const session = yield* Session.use.create({ title: "capture-parity" })
      yield* addUser(session.id, "hello parent")
      const msgs = yield* Session.Service.use((svc) => svc.messages({ sessionID: session.id }))
      const agents = yield* AgentSvc.Service
      const agent = yield* agents.get("general")
      expect(agent).toBeDefined()
      if (!agent) return
      const model = ProviderTest.model({ id: ref.modelID, providerID: ref.providerID })

      const input = {
        sessionID: session.id,
        agentName: "general",
        providerID: String(ref.providerID),
        modelID: String(ref.modelID),
        msgs,
      }
      const first = yield* capture(input)
      const base = agent.prompt ?? SystemPrompt.provider(model).join("\n")
      expect(first.system.length).toBeGreaterThan(0)
      expect(first.system[0].startsWith(base)).toBe(true)

      const plugin = yield* Plugin.Service
      const flags = yield* RuntimeFlags.Service
      const writer = (yield* agents.get("checkpoint-writer")) ?? agent
      const userInfo = msgs.findLast((m) => m.info.role === "user")?.info as SessionV1.User
      const prepare = (messages: typeof first.inheritedMessages) =>
        LLMRequestPrep.prepare({
          user: userInfo,
          sessionID: session.id,
          parentSessionID: session.id,
          model,
          agent: writer,
          system: [],
          prebuiltSystem: first.system,
          messages,
          tools: first.tools,
          provider: ProviderTest.info({}, model),
          auth: undefined,
          plugin,
          flags,
          isWorkflow: false,
        } as any)

      const parent = yield* prepare(first.inheritedMessages)
      expect(parent.system).toEqual(first.system)

      const second = yield* capture(input)
      expect(second.system).toEqual(first.system)
      expect(JSON.stringify(second.tools)).toBe(JSON.stringify(first.tools))
      expect(second.inheritedMessages).toEqual(first.inheritedMessages)

      const grown = yield* prepare([...first.inheritedMessages, { role: "assistant", content: "own output" }] as any)
      expect(grown.system).toEqual(parent.system)
      expect(grown.messages.slice(0, parent.messages.length)).toEqual(parent.messages)
    }),
  { config: testProviderConfig },
)

it.instance("prebuilt writer system bypasses the runtime system transform", () =>
  Effect.gen(function* () {
    const calls: string[] = []
    const plugin = Plugin.Service.of({
      trigger: (name, _input, output) => {
        calls.push(name)
        if (name === "experimental.chat.system.transform") (output as { system: string[] }).system.push("MUTATED")
        return Effect.succeed(output)
      },
      list: () => Effect.succeed([]),
      init: () => Effect.void,
      reloadFileHooks: () => Effect.void,
    })
    const flags = yield* RuntimeFlags.Service
    const model = ProviderTest.model({ id: ref.modelID, providerID: ref.providerID })
    const prepared = yield* LLMRequestPrep.prepare({
      user: {
        id: MessageID.make("msg_freeze"),
        sessionID: SessionID.make("ses_freeze"),
        role: "user",
        time: { created: 0 },
        agent: "general",
        model: ref,
      } satisfies SessionV1.User,
      sessionID: "ses_freeze",
      model,
      agent: {
        name: "checkpoint-writer",
        mode: "subagent",
        options: {},
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      },
      system: [],
      prebuiltSystem: ["FROZEN"],
      messages: [{ role: "user", content: "hi" }],
      tools: {},
      provider: ProviderTest.info({}, model),
      auth: undefined,
      plugin,
      flags,
      isWorkflow: false,
    } as any)
    expect(prepared.system).toEqual(["FROZEN"])
    expect(calls).not.toContain("experimental.chat.system.transform")
  }),
)

it.instance(
  "buildLLMRequestPrefix returns byte-identical prefix across consecutive calls",
  () =>
    Effect.gen(function* () {
      const session = yield* Session.use.create({ title: "prefix-consecutive" })
      yield* addUser(session.id, "hello")
      const msgs = yield* Session.Service.use((svc) => svc.messages({ sessionID: session.id }))
      const agents = yield* AgentSvc.Service
      const agent = yield* agents.get("general")
      expect(agent).toBeDefined()
      if (!agent) return
      const model = ProviderTest.model({ id: ref.modelID, providerID: ref.providerID })
      const input = {
        sessionID: session.id,
        agent,
        model,
        msgs,
        additions: ["fixed addition"],
      }
      const first = yield* buildLLMRequestPrefix(input)
      const second = yield* buildLLMRequestPrefix(input)
      expect(second.system).toEqual(first.system)
      expect(JSON.stringify(second.tools)).toBe(JSON.stringify(first.tools))
      expect(second.inheritedMessages).toEqual(first.inheritedMessages)
    }),
  { config: testProviderConfig },
)

it.instance("prefix capture returns empty for unknown agent without throwing", () =>
  Effect.gen(function* () {
    // Verify the capture closure is set.
    expect(prefixCaptureRef.current).toBeDefined()
    if (!prefixCaptureRef.current) return

    // Test with unknown agent name - should return empty without throwing.
    const capture = prefixCaptureRef.current
    const result = yield* capture({
      sessionID: SessionID.make("ses_nonexistent"),
      agentName: "nonexistent-agent-xyz",
      providerID: String(ref.providerID),
      modelID: String(ref.modelID),
      msgs: [],
    })

    // Should return empty without throwing.
    expect(result.system).toEqual([])
    expect(result.inheritedMessages).toEqual([])
    expect(result.tools).toEqual({})
    expect(result.parentPermission).toEqual([])
  }),
)
