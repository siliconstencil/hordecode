// Parity with upstream reference packages/opencode/test/turn-heartbeat.test.ts.
//
//  runLoop must call SupervisorRegistryService.updateTurn once per model
// step. Session.create auto-registers the ("main") supervisor row with
// turn_count=0 and last_turn_time/time.updated pinned to registration. Without
// the per-step heartbeat (added at packages/opencode/src/session/prompt.ts
// right after `step++`, mirroring upstream session/prompt.ts:3431-3433) the
// orchestrator cannot tell a progressing child from a stalled one
// (turnCount frozen at 0, timestamps frozen for the whole turn).
//
// Drive a 2-step turn (tool call -> text) and assert the row's turn_count
// advanced past 0 and last_turn_time / time.updated moved forward from the
// values captured at registration.

import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Database } from "@opencode-ai/core/database/database"
import { SupervisorRegistryTable } from "@opencode-ai/supervisor/supervisor.sql"
import { and, eq, sql } from "drizzle-orm"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceStore } from "@/project/instance-store"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { EventV2Bridge } from "@/event-v2-bridge"
import { expect } from "bun:test"
import { Duration, Effect, Exit, Fiber, Layer } from "effect"
import * as TestClock from "effect/testing/TestClock"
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
import { Image } from "@/image/image"
import { Question } from "../../src/question"
import { Todo } from "../../src/session/todo"
import { Session } from "../../src/session/session"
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
import { Skill } from "../../src/skill"
import { SystemPrompt } from "../../src/session/system"
import { Shell } from "@opencode-ai/core/shell"
import { Snapshot } from "../../src/snapshot"
import { ToolRegistry } from "@/tool/registry"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"
import { Truncate } from "@/tool/truncate"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { Format } from "../../src/format"
import { TestInstance, withTmpdirInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { TestLLMServer } from "../lib/llm-server"
import { RuntimeFlags } from "@/effect/runtime-flags"

const noopBootstrapLayer = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))

const summary = Layer.succeed(
  SessionSummary.Service,
  SessionSummary.Service.of({
    summarize: () => Effect.void,
    diff: () => Effect.succeed([]),
    computeDiff: () => Effect.succeed([]),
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
      startAuth: () => Effect.die("unexpected MCP auth in turn-heartbeat test"),
      authenticate: () => Effect.die("unexpected MCP auth in turn-heartbeat test"),
      finishAuth: () => Effect.die("unexpected MCP auth in turn-heartbeat test"),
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

const supervisorRegistryNode = LayerNode.make({
  service: SupervisorRegistryService.Service,
  layer: SupervisorRegistryService.defaultLayer as Layer.Layer<SupervisorRegistryService.Service, never, never>,
  deps: [],
})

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
  supervisorRegistryNode,
])

const makeHttp = AppNodeBuilder.build(
  LayerNode.group([promptRoot, testLLMServerNode]),
  [
    [SessionSummary.node, summary],
    [LSP.node, lsp],
    [MCP.node, makeMcp()],
    [RuntimeFlags.node, runtimeFlags],
    [InstanceStore.bootstrapNode, noopBootstrapLayer],
  ] as const,
)

const it = testEffect(makeHttp)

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

it.instance("runLoop emits a per-step turn heartbeat on the supervisor registry row", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service

    const session = yield* sessions.create({
      title: "turn heartbeat",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    // Snapshot the auto-registered main supervisor row before the turn runs.
    const before = yield* registry.get(session.id, "main")
    expect(before).toBeDefined()
    expect(before!.turnCount).toBe(0)
    const beforeTurnTime = before!.lastTurnTime
    const beforeUpdated = before!.time.updated

    // Force a multi-step loop: first step is a tool call (finish=tool-calls,
    // loop continues), second step produces final text (finish=stop).
    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.tool("first", { value: "first" })
    yield* llm.text("second")

    yield* prompt.loop({ sessionID: session.id })
    // Two model steps -> two LLM calls -> two heartbeats.
    expect(yield* llm.calls).toBe(2)

    const after = yield* registry.get(session.id, "main")
    expect(after).toBeDefined()
    // turn_count is the strong signal: it only advances via updateTurn.
    expect(after!.turnCount).toBeGreaterThan(0)
    expect(after!.turnCount).toBe(2)
    // last_turn_time and time.updated advanced from registration.
    expect(after!.lastTurnTime).toBeGreaterThanOrEqual(beforeTurnTime)
    expect(after!.time.updated).toBeGreaterThanOrEqual(beforeUpdated)
    // Combined: at least one timestamp strictly moved forward past
    // registration, proving mid-flight progress was recorded.
    expect(after!.lastTurnTime + after!.time.updated).toBeGreaterThan(beforeTurnTime + beforeUpdated)
  }),
)

it.instance("settles the main supervisor row idle with success after a completed turn", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service

    const session = yield* sessions.create({
      title: "main row success",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const before = yield* registry.get(session.id, "main")
    expect(before?.status).toBe("pending")
    expect(before?.lastOutcome).toBeUndefined()

    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.text("done")
    yield* prompt.loop({ sessionID: session.id })

    const after = yield* registry.get(session.id, "main")
    expect(after?.status).toBe("idle")
    expect(after?.lastOutcome).toBe("success")
    expect(after?.lastError).toBeUndefined()
  }),
)

it.instance("settles the main supervisor row idle with failure when the turn fails", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service

    const session = yield* sessions.create({
      title: "main row failure",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.error(400, { error: { message: "boom" } })
    yield* prompt.loop({ sessionID: session.id })

    const after = yield* registry.get(session.id, "main")
    expect(after?.status).toBe("idle")
    expect(after?.lastOutcome).toBe("failure")
    expect(after?.lastError).toContain("boom")
  }),
)

it.instance("settles the main supervisor row idle with cancelled when the turn is interrupted", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service

    const session = yield* sessions.create({
      title: "main row cancelled",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* prompt.prompt({
      sessionID: session.id,
      agent: "build",
      noReply: true,
      parts: [{ type: "text", text: "hello" }],
    })
    yield* llm.hang
    const fiber = yield* prompt.loop({ sessionID: session.id }).pipe(Effect.forkChild)
    yield* llm.wait(1)
    yield* prompt.cancel(session.id)
    yield* Fiber.await(fiber)

    const after = yield* registry.get(session.id, "main")
    expect(after?.status).toBe("idle")
    expect(after?.lastOutcome).toBe("cancelled")
    expect(after?.lastError).toBeUndefined()
  }),
)

it.instance("shell tool progress refreshes supervisor activity", () =>
  Effect.gen(function* () {
    yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service

    const session = yield* sessions.create({
      title: "shell activity heartbeat",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    const stale = Date.now() - 10 * 60 * 1000
    const { db } = yield* Database.Service
    yield* db
      .update(SupervisorRegistryTable)
      .set({ last_activity_time: stale, last_turn_time: stale, time_updated: stale })
      .where(
        and(
          eq(SupervisorRegistryTable.session_id, session.id),
          eq(SupervisorRegistryTable.supervisor_id, "main"),
        ),
      )
      .run()
      .pipe(Effect.orDie)

    const result = yield* prompt.shell({
      sessionID: session.id,
      agent: "build",
      command: "printf hello",
    })
    expect(result.info.role).toBe("assistant")

    const after = yield* registry.get(session.id, "main")
    expect(after).toBeDefined()
    expect(after!.lastActivityTime ?? 0).toBeGreaterThan(stale)
  }),
)

it.instance("chunky shell turn writes supervisor activity sparsely", () =>
  Effect.gen(function* () {
    yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const { db } = yield* Database.Service

    const session = yield* sessions.create({
      title: "shell chunky writes",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })

    yield* db.run(sql`CREATE TABLE IF NOT EXISTS activity_shell_writes (id integer PRIMARY KEY, n integer NOT NULL)`)
    yield* db.run(sql`INSERT OR REPLACE INTO activity_shell_writes (id, n) VALUES (1, 0)`)
    yield* db.run(
      sql`CREATE TRIGGER IF NOT EXISTS count_activity_shell_update AFTER UPDATE ON supervisor_registry BEGIN UPDATE activity_shell_writes SET n = n + 1 WHERE id = 1; END`,
    )

    yield* Effect.gen(function* () {
      const result = yield* prompt.shell({
        sessionID: session.id,
        agent: "build",
        command: Array.from({ length: 25 }, (_, i) => `/bin/echo chunk-${i}; sleep 0.04`).join("; "),
      })
      expect(result.info.role).toBe("assistant")
      const part = result.parts[0]
      expect(part.type === "tool" && part.state.status === "completed" ? part.state.output : "").toContain("chunk-24")
      const row = (yield* db.get(sql`SELECT n FROM activity_shell_writes WHERE id = 1`)) as { n: number }
      expect(row.n).toBe(2)
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* db.run(sql`DROP TRIGGER IF EXISTS count_activity_shell_update`).pipe(Effect.orDie)
          yield* db.run(sql`DROP TABLE IF EXISTS activity_shell_writes`).pipe(Effect.orDie)
        }),
      ),
    )
  }),
)

it.instance("child bash tool progress refreshes child row not main", () =>
  Effect.gen(function* () {
    const { llm } = yield* useServerConfig(providerCfg)
    const prompt = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const registry = yield* SupervisorRegistryService.Service
    const { db } = yield* Database.Service

    const parent = yield* sessions.create({
      title: "parent activity",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    const child = yield* sessions.create({
      parentID: parent.id,
      title: "child activity",
      permission: [{ permission: "*", pattern: "*", action: "allow" }],
    })
    yield* registry.register({
      sessionID: child.id,
      supervisorID: "general-1",
      mode: "subagent",
      parentSupervisorID: "main",
      agent: "general",
      description: "chatty child",
      contextMode: "none",
      background: true,
      lifecycle: "ephemeral",
    })
    yield* registry.updateStatus(child.id, "general-1", { status: "running" })
    const beforeChildMain = yield* registry.get(child.id, "main")
    const beforeParentMain = yield* registry.get(parent.id, "main")

    yield* db.run(
      sql`CREATE TABLE IF NOT EXISTS r183c_child_activity_writes (id integer PRIMARY KEY, supervisor_id text NOT NULL, n integer NOT NULL)`,
    )
    yield* db.run(
      sql`INSERT OR REPLACE INTO r183c_child_activity_writes (id, supervisor_id, n) VALUES (1, 'general-1', 0), (2, 'main', 0)`,
    )
    yield* db.run(
      sql`CREATE TRIGGER IF NOT EXISTS r183c_count_child_activity AFTER UPDATE ON supervisor_registry BEGIN UPDATE r183c_child_activity_writes SET n = n + 1 WHERE supervisor_id = NEW.supervisor_id AND OLD.turn_count = NEW.turn_count AND OLD.status = NEW.status; END`,
    )

    yield* Effect.gen(function* () {
      yield* prompt.prompt({
        sessionID: child.id,
        agent: "build",
        agentID: "general-1",
        noReply: true,
        parts: [{ type: "text", text: "run chatty child" }],
      })
      yield* llm.tool("bash", {
        command: Array.from({ length: 25 }, (_, i) => `/bin/echo child-chunk-${i}; sleep 0.04`).join("; "),
        description: "chatty child bash",
        timeout: 30_000,
      })
      yield* llm.text("child done")
      yield* prompt.loop({ sessionID: child.id, agentID: "general-1" })
      expect(yield* llm.calls).toBe(2)
      const generalWrites = (yield* db.get(sql`SELECT n FROM r183c_child_activity_writes WHERE id = 1`)) as {
        n: number
      }
      const mainWrites = (yield* db.get(sql`SELECT n FROM r183c_child_activity_writes WHERE id = 2`)) as { n: number }
      expect(generalWrites.n).toBe(2)
      expect(mainWrites.n).toBe(0)
      const afterChildMain = yield* registry.get(child.id, "main")
      const afterParentMain = yield* registry.get(parent.id, "main")
      expect(afterChildMain?.lastActivityTime ?? null).toBe(beforeChildMain?.lastActivityTime ?? null)
      expect(afterChildMain?.turnCount ?? null).toBe(beforeChildMain?.turnCount ?? null)
      expect(afterParentMain?.lastActivityTime ?? null).toBe(beforeParentMain?.lastActivityTime ?? null)
      expect(afterParentMain?.turnCount ?? null).toBe(beforeParentMain?.turnCount ?? null)
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          yield* db.run(sql`DROP TRIGGER IF EXISTS r183c_count_child_activity`).pipe(Effect.orDie)
          yield* db.run(sql`DROP TABLE IF EXISTS r183c_child_activity_writes`).pipe(Effect.orDie)
        }),
      ),
    )
  }),
)

it.effect("child bash output past stuck threshold raises no stuck event", () =>
  withTmpdirInstance()(
    Effect.gen(function* () {
      const { dir, llm } = yield* useServerConfig(providerCfg)
      const prompt = yield* SessionPrompt.Service
      const sessions = yield* Session.Service
      const registry = yield* SupervisorRegistryService.Service
      const { db } = yield* Database.Service

      const parent = yield* sessions.create({
        title: "parent fake clock",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      const child = yield* sessions.create({
        parentID: parent.id,
        title: "child fake clock",
        permission: [{ permission: "*", pattern: "*", action: "allow" }],
      })
      yield* registry.register({
        sessionID: child.id,
        supervisorID: "general-1",
        mode: "subagent",
        parentSupervisorID: "main",
        agent: "general",
        description: "chatty child fake clock",
        contextMode: "none",
        background: true,
        lifecycle: "ephemeral",
      })
      yield* registry.updateStatus(child.id, "general-1", { status: "running" })
      yield* prompt.prompt({
        sessionID: child.id,
        agent: "build",
        agentID: "general-1",
        noReply: true,
        parts: [{ type: "text", text: "run chatty child" }],
      })

      const ready = path.join(dir, ".r183c-ready")
      const hold = path.join(dir, ".r183c-hold")
      yield* llm.tool("bash", {
        command: `echo ready > ${JSON.stringify(ready)}; i=0; while [ ! -f ${JSON.stringify(hold)} ]; do echo S2CHUNK-$i; i=$((i+1)); sleep 0.05; done`,
        description: "chatty child fake clock bash",
        timeout: 900_000,
      })
      yield* llm.text("child done")
      const fiber = yield* prompt.loop({ sessionID: child.id, agentID: "general-1" }).pipe(Effect.forkChild)
      yield* Effect.promise(async () => {
        const deadline = Date.now() + 5000
        while (Date.now() < deadline) {
          if (await Bun.file(ready).exists()) return
          await Bun.sleep(20)
        }
        throw new Error("child bash never started")
      })
      yield* db
        .update(SupervisorRegistryTable)
        .set({ last_activity_time: 0, last_turn_time: 0, time_updated: 0 })
        .where(
          and(
            eq(SupervisorRegistryTable.session_id, child.id),
            eq(SupervisorRegistryTable.supervisor_id, "general-1"),
          ),
        )
        .run()
        .pipe(Effect.orDie)

      for (let k = 1; k <= 9; k++) {
        yield* TestClock.adjust(Duration.seconds(40))
        // A touch during TestClock.adjust can observe an intermediate timer timestamp (up to 20s behind),
        // and the 30s activity throttle skips later chunks until fake time moves on again.
        // Require activity no older than the throttle window so the fake clock never outruns the heartbeat.
        const minimum = k * 40_000 - 25_000
        const deadline = Date.now() + 5000
        while (true) {
          const row = (yield* db.get(
            sql`SELECT last_activity_time AS t FROM supervisor_registry WHERE session_id = ${child.id} AND supervisor_id = 'general-1'`,
          )) as { t: number | null }
          if ((row.t ?? 0) >= minimum) break
          if (Date.now() >= deadline) {
            throw new Error(`child activity did not reach ${minimum}ms (last_activity_time=${row.t ?? null})`)
          }
          yield* Effect.promise(() => Bun.sleep(20))
        }
      }
      yield* Effect.promise(() => Bun.write(hold, "done"))
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isSuccess(exit)).toBe(true)
      expect(yield* llm.calls).toBe(2)
      const stuck = (yield* db.get(
        sql`SELECT COUNT(*) AS n FROM supervisor_stuck_event WHERE session_id = ${child.id}`,
      )) as { n: number }
      expect(stuck.n).toBe(0)
    }),
  ),
)
