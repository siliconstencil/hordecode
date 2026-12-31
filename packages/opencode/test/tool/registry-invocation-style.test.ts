import { afterEach, describe, expect } from "bun:test"
import path from "path"
import os from "os"
import fs from "fs/promises"
import { Effect, Layer, Schema, Scope } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { memoMap } from "@opencode-ai/core/effect/memo-map"
import { Database } from "@opencode-ai/core/database/database"
import { ToolRegistry } from "@/tool/registry"
import { disposeAllInstances, trackTmpdir } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { TestConfig } from "../fixture/config"
import { Config } from "@/config/config"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Plugin } from "@/plugin"
import { Agent } from "@/agent/agent"
import { InstanceState } from "@/effect/instance-state"
import { ToolJsonSchema } from "@/tool/json-schema"
import { ProviderTransform } from "@/provider/transform"
import { LLMRequestPrep } from "@/session/llm/request"
import { tool as aiTool, jsonSchema } from "ai"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap"
import TASK_DESCRIPTION from "@/tool/task.txt"
import TASK_SHELL_DESCRIPTION from "@/tool/task.shell.txt"
import SESSION_DESCRIPTION from "@/tool/session.txt"
import SESSION_SHELL_DESCRIPTION from "@/tool/session.shell.txt"

async function buildDatabaseLayer(filename: string): Promise<Layer.Layer<Database.Service, never, never>> {
  const layer = Database.layerFromPath(filename) as Layer.Layer<Database.Service, never, never>
  const database = await Effect.runPromise(
    Effect.gen(function* () {
      const databaseScope = yield* Scope.make()
      const context = yield* Layer.buildWithMemoMap(layer, memoMap, databaseScope)
      return yield* Database.Service.pipe(Effect.provide(context))
    }),
  )
  return Layer.succeed(Database.Service, database)
}

const databasePath =
  process.env.OPENCODE_DB ?? path.join(trackTmpdir(await fs.mkdtemp(path.join(os.tmpdir(), "opencode-registry-invstyle-"))), "test.db")
const databaseLayer = await buildDatabaseLayer(databasePath)
const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const root = LayerNode.group([ToolRegistry.node, Agent.node])

function configLayer(config: ConfigV1.Info) {
  return TestConfig.layer({
    get: () => Effect.succeed(config),
    directories: () => InstanceState.directory.pipe(Effect.map((dir) => [path.join(dir, ".opencode")])),
  })
}

function build(config: ConfigV1.Info, pluginLayer?: Layer.Layer<Plugin.Service>) {
  return AppNodeBuilder.build(root, [
    [Config.node, configLayer(config)],
    [RuntimeFlags.node, RuntimeFlags.layer()],
    [Database.node, databaseLayer],
    [InstanceStore.bootstrapNode, noopBootstrap],
    ...(pluginLayer ? [[Plugin.node, pluginLayer] as const] : []),
  ])
}

function list() {
  return Effect.gen(function* () {
    const registry = yield* ToolRegistry.Service
    const agents = yield* Agent.Service
    return yield* registry.tools({
      providerID: ProviderV2.ID.opencode,
      modelID: ModelV2.ID.make("test"),
      agent: yield* agents.defaultInfo(),
    })
  })
}

function snapshot(tools: ReadonlyArray<Parameters<typeof ToolJsonSchema.fromTool>[0]>) {
  return tools.map((tool) => ({
    id: tool.id,
    // The shell text names the machine's temp folder; the hash must not depend on where the test runs.
    description: tool.description.replaceAll(path.join(os.tmpdir(), "hordecode"), "<tmp>/hordecode"),
    rawJsonSchema: tool.jsonSchema ?? null,
    schema: ToolJsonSchema.fromTool(tool),
  }))
}

// Rebased for (plan_exit registered by default, MiMo 0.1.12 registry.ts:261,294); proven sole delta.
// Rebased again: the skill_search description no longer says "non-Harness" (tool/skill-search.ts); proven sole delta.
// Rebased again: session send scope sentence (tool/session.txt) and the workflow list operation (tool/workflow.txt,
// tool/workflow.ts schema); proven sole delta by reverting those three files (hash returns to the previous value).
// 0.1.9: skill_search description changed with gated skill search (session/skill-search-gate.ts); with
// HORDECODE_SKILL_SEARCH_GATED=0 the previous hash e4f7fa9d9a9f... still matches.
// 0.1.9: cron missed-run catch-up and OS scheduler guidance (tool/cron.txt); proven sole delta by
// restoring the previous cron.txt (hash returns to 6185af43d208...).
// 0.1.9: history tool `archive` parameter (search inside archived months); previous hash 56bb52b2b30a....
// Session tool text states how `session ask` differs from peer messaging and that nesting goes through
// `supervisor` (tool/session.txt, session.shell.txt; the only tool text changed); previous hash 26cf4bec258c....
// Session approve and grant-approval ask the user first (permission session_approval, tool/session.txt;
// the only tool text changed); previous hash 3c3372f8113a....
// 0.1.9 file tools: write.txt and multiedit.txt state read-first enforcement (tool/write.ts, multiedit.ts);
// previous hash 9779b3b4d9b9... then d2cb4f13f9cf....
const DEFAULT_REGISTRY_SHA256 = "b3b4f513564fc4b878129676082858e46a606f96e1258216a5b941bbf0746497"

describe("registry invocation style", () => {
  afterEach(disposeAllInstances)

  const itDefault = testEffect(build({}))
  const itShell = testEffect(build({ tool: { invocation_style: "shell" } }))
  const itOverride = testEffect(
    build({ tool: { invocation_style: "shell", invocation_style_by_tool: { task: "json" } } }),
  )
  const itFallback = testEffect(build({ tool: { invocation_style_by_tool: { read: "shell" } } }))

  itDefault.instance("keeps default registry output byte-identical", () =>
    Effect.gen(function* () {
      const tools = yield* list()
      const hash = new Bun.CryptoHasher("sha256").update(JSON.stringify(snapshot(tools))).digest("hex")
      expect(hash).toBe(DEFAULT_REGISTRY_SHA256)
    }),
  )

  itFallback.instance("falls back to JSON and warns once per tool id when shell has no shell field", () =>
    Effect.gen(function* () {
      const original = process.stderr.write
      const writes: string[] = []
      process.stderr.write = ((chunk: string | Uint8Array) => {
        writes.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString())
        return true
      }) as unknown as typeof process.stderr.write
      try {
        const first = yield* list()
        yield* list()
        const read = first.find((tool) => tool.id === "read")
        expect(read).toBeDefined()
        if (!read) return
        expect(read.description.length).toBeGreaterThan(0)
        expect(JSON.stringify(ToolJsonSchema.fromTool(read))).not.toContain('"script"')
        const warnings = writes.filter((line) =>
          line.includes("tool 'read' configured with invocation_style='shell' but has no shell field; falling back to JSON"),
        )
        expect(warnings.length).toBe(1)
      } finally {
        process.stderr.write = original
      }
    }),
  )

  itShell.instance("uses shell schema and description for task and session", () =>
    Effect.gen(function* () {
      const tools = yield* list()
      const task = tools.find((tool) => tool.id === "task")
      const session = tools.find((tool) => tool.id === "session")
      expect(task).toBeDefined()
      expect(session).toBeDefined()
      if (!task || !session) return

      expect(task.description).toBe(TASK_SHELL_DESCRIPTION)
      expect(session.description).toBe(SESSION_SHELL_DESCRIPTION)
      expect(JSON.stringify(ToolJsonSchema.fromTool(task))).toContain('"script"')
      expect(JSON.stringify(ToolJsonSchema.fromTool(task))).not.toContain('"operation"')
      expect(JSON.stringify(task.jsonSchema)).toContain('"script"')
      expect(JSON.stringify(ToolJsonSchema.fromTool(session))).toContain('"script"')
      expect(JSON.stringify(ToolJsonSchema.fromTool(session))).not.toContain('"operation"')
      expect(JSON.stringify(session.jsonSchema)).toContain('"script"')
    }),
  )

  itOverride.instance("per-tool JSON override wins over global shell", () =>
    Effect.gen(function* () {
      const tools = yield* list()
      const task = tools.find((tool) => tool.id === "task")
      const session = tools.find((tool) => tool.id === "session")
      expect(task).toBeDefined()
      expect(session).toBeDefined()
      if (!task || !session) return

      expect(task.description).toBe(TASK_DESCRIPTION)
      expect(JSON.stringify(ToolJsonSchema.fromTool(task))).toContain('"operation"')
      expect(JSON.stringify(ToolJsonSchema.fromTool(task))).not.toContain('"script"')
      expect(session.description).toBe(SESSION_SHELL_DESCRIPTION)
      expect(JSON.stringify(ToolJsonSchema.fromTool(session))).toContain('"script"')
    }),
  )

  const seen: Array<{ toolID: string; description: string; parameters: unknown }> = []
  const pluginLayer = Layer.succeed(
    Plugin.Service,
    Plugin.Service.of({
      init: () => Effect.void,
      trigger: ((
        name: string,
        input: { toolID?: string },
        output: { description: string; parameters: unknown; jsonSchema?: unknown },
      ) => {
        if (name === "tool.definition" && input.toolID) {
          seen.push({ toolID: input.toolID, description: output.description, parameters: output.parameters })
          if (input.toolID === "task") {
            output.description = "PLUGIN-TASK-DESCRIPTION"
            output.parameters = Schema.Struct({ bogus: Schema.String })
            output.jsonSchema = { type: "object", properties: { bogus: { type: "string" } } }
          }
          if (input.toolID === "read") {
            output.description = "PLUGIN-READ-DESCRIPTION"
            output.jsonSchema = { type: "object", properties: { bogus: { type: "string" } } }
          }
        }
        return Effect.succeed(output)
      }) as unknown as Plugin.Interface["trigger"],
      list: () => Effect.succeed([]),
      reloadFileHooks: () => Effect.void,
    }),
  )
  const itPlugin = testEffect(build({ tool: { invocation_style: "shell" } }, pluginLayer))

  itPlugin.instance("runs plugin tool.definition before shell replacement and never leaks stale plugin schema", () =>
    Effect.gen(function* () {
      const tools = yield* list()
      const task = tools.find((tool) => tool.id === "task")
      const read = tools.find((tool) => tool.id === "read")
      expect(task).toBeDefined()
      expect(read).toBeDefined()
      if (!task || !read) return

      const taskSeen = seen.find((entry) => entry.toolID === "task")
      expect(taskSeen?.description).toBe(TASK_DESCRIPTION)
      expect(taskSeen?.parameters).not.toBe(task.parameters)

      expect(task.description).toBe(TASK_SHELL_DESCRIPTION)
      expect(JSON.stringify(ToolJsonSchema.fromTool(task))).toContain('"script"')
      expect(JSON.stringify(ToolJsonSchema.fromTool(task))).not.toContain('"bogus"')
      expect(JSON.stringify(task.jsonSchema)).not.toContain('"bogus"')

      expect(read.description).toContain("PLUGIN-READ-DESCRIPTION")
      expect(JSON.stringify(ToolJsonSchema.fromTool(read))).toContain('"bogus"')
    }),
  )
})

describe("OpenAI Responses tool root schemas", () => {
  const itSchema = testEffect(build({}))

  itSchema.instance("every registered tool root schema is a plain object schema", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const agents = yield* Agent.Service
      const agent = yield* agents.defaultInfo()
      const listed = yield* registry.tools({
        providerID: ProviderV2.ID.make("openai"),
        modelID: ModelV2.ID.make("gpt-5.2"),
        agent,
      })
      const model = {
        id: "openai/gpt-5.2",
        providerID: "openai",
        api: { id: "gpt-5.2", url: "https://api.openai.com/v1", npm: "@ai-sdk/openai" },
        name: "GPT-5.2",
        capabilities: {
          temperature: true,
          reasoning: true,
          attachment: true,
          toolcall: true,
          input: { text: true, audio: false, image: true, video: false, pdf: false },
          output: { text: true, audio: false, image: false, video: false, pdf: false },
          interleaved: false,
        },
        cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
        limit: { context: 128_000, output: 4096 },
        status: "active",
        options: {},
        headers: {},
      } as any
      const tools: Record<string, any> = {}
      for (const item of listed) {
        const schema = ProviderTransform.schema(model, ToolJsonSchema.fromTool(item))
        tools[item.id] = aiTool({ description: item.description, inputSchema: jsonSchema(schema) })
      }
      const prepared = yield* LLMRequestPrep.prepare({
        user: {
          id: "msg_user-test",
          sessionID: "test-session-openai-schema",
          role: "user",
          time: { created: Date.now() },
          agent: agent.name,
          model: { providerID: "openai", modelID: "gpt-5.2" },
        } as any,
        sessionID: "test-session-openai-schema",
        model,
        agent: agent as any,
        system: [],
        messages: [{ role: "user", content: "Hello" }],
        tools,
        provider: { id: "openai", options: {} } as any,
        auth: undefined,
        plugin: {
          trigger: (_name: string, _input: unknown, output: unknown) => Effect.succeed(output),
          list: () => Effect.succeed([]),
          init: () => Effect.void,
        } as any,
        flags: { outputTokenMax: 32_000, client: "test" } as any,
        isWorkflow: false,
      })
      const roots = Object.fromEntries(
        Object.entries(prepared.tools).map(([id, tool]: [string, any]) => {
          const schema = tool.inputSchema?.jsonSchema
          return [id, { type: schema?.type, keys: Object.keys(schema ?? {}).sort() }]
        }),
      )
      expect(Object.keys(roots).length).toBeGreaterThanOrEqual(23)
      for (const [id, root] of Object.entries(roots) as [string, any][]) {
        expect({ id, type: root.type }).toEqual({ id, type: "object" })
        expect({ id, anyOf: root.keys.includes("anyOf") }).toEqual({ id, anyOf: false })
        expect({ id, oneOf: root.keys.includes("oneOf") }).toEqual({ id, oneOf: false })
      }
      expect(Object.keys(roots)).toContain("cron")
      expect(Object.keys(roots)).toContain("task")
      expect(Object.keys(roots)).toContain("session")
      expect(Object.keys(roots)).toContain("supervisor")
    }),
  )
})
