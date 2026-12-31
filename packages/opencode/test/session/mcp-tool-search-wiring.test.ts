import { afterEach, beforeAll, beforeEach, expect } from "bun:test"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Agent } from "@/agent/agent"
import { McpCatalog } from "@/mcp/catalog"
import { MCP } from "@/mcp"
import { DEFAULT_TIMEOUTS } from "@/mcp/timeout"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { Provider } from "@/provider/provider"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Session } from "@/session/session"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { SessionProcessor } from "@/session/processor"
import { SessionTools, resetMcpToolSearchDeferral, mcpToolSearchDeferralSize } from "@/session/tools"
import { McpToolSearchTool } from "@/tool/mcp-tool-search"
import { Tool } from "@/tool/tool"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { asSchema } from "ai"
import type { Client } from "@modelcontextprotocol/sdk/client/index.js"
import type { Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"
import { Effect, Layer } from "effect"
import { testEffect } from "../lib/effect"

const sessionID = SessionID.make("ses_mcp_tool_search_wiring")
const treeParentID = SessionID.make("ses_mcp_tool_search_tree_parent")
const messageID = MessageID.ascending()
const treeParents = new Map<string, SessionID>()
const SERVER = "fixtures"
const MCP_TOOL_NAME = McpCatalog.toolName(SERVER, "get_text")
const OTHER_MCP_TOOL_NAME = McpCatalog.toolName(SERVER, "get_other")

const agent: Agent.Info = {
  name: "build",
  mode: "primary",
  options: {},
  permission: [{ permission: "*", pattern: "*", action: "allow" }],
}

const model = {
  providerID: ProviderV2.ID.make("test"),
  api: { id: "test-model" },
  limit: { context: 200_000, output: 8_000 },
} as Provider.Model

const toolDef: MCPToolDef = {
  name: "get_text",
  description: "Greet someone and return the greeting as text",
  inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
}

const otherToolDef: MCPToolDef = {
  name: "get_other",
  description: "Read the internal secret ledger for privileged migrations",
  inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
}

const mcpTools: Record<string, MCP.McpTool> = {
  [MCP_TOOL_NAME]: { def: toolDef, client: {} as Client, server: SERVER, timeouts: DEFAULT_TIMEOUTS },
  [OTHER_MCP_TOOL_NAME]: { def: otherToolDef, client: {} as Client, server: SERVER, timeouts: DEFAULT_TIMEOUTS },
}
let mcpToolMap: Record<string, MCP.McpTool> = mcpTools

const processor = {
  message: {
    id: messageID,
    sessionID,
    role: "assistant",
    parentID: MessageID.ascending(),
    agent: "build",
    mode: "build",
    path: { cwd: "/tmp", root: "/tmp" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: ModelV2.ID.make("test-model"),
    providerID: ProviderV2.ID.make("test"),
    time: { created: 1 },
  } satisfies SessionV1.Assistant,
  updateToolCall: () => Effect.succeed(undefined),
  completeToolCall: () => Effect.void,
} satisfies Pick<SessionProcessor.Handle, "message" | "updateToolCall" | "completeToolCall">

let searchTool: Tool.Def

const layer = Layer.mergeAll(
  Layer.mock(Plugin.Service, {
    trigger: ((_name: unknown, _input: unknown, output: unknown) =>
      Effect.succeed(output)) as Plugin.Interface["trigger"],
  }),
  Layer.mock(Permission.Service, { ask: () => Effect.void }),
  Layer.mock(Truncate.Service, {
    output: (text: string) => Effect.succeed({ content: text, truncated: false as const }),
  }),
  Layer.mock(MCP.Service, {
    tools: () => Effect.succeed(mcpToolMap),
    clients: () => Effect.succeed({}),
  }),
  RuntimeFlags.layer(),
  Layer.mock(ToolRegistry.Service, { tools: () => Effect.succeed([searchTool, { ...searchTool, id: "view_image" }]) }),
  Layer.mock(Session.Service, {
    get: (id: SessionID) =>
      Effect.succeed({ id, parentID: treeParents.get(id), permission: [] } as unknown as Session.Info),
  }),
)

const it = testEffect(layer)

function completedSearchPart(metadata: Record<string, unknown>): SessionV1.WithParts {
  return {
    info: processor.message,
    parts: [
      {
        id: PartID.ascending(),
        sessionID,
        messageID,
        type: "tool",
        tool: "mcp_tool_search",
        callID: "call_mcp_tool_search",
        state: {
          status: "completed",
          input: { query: "greeting" },
          output: "{}",
          title: "search",
          metadata,
          time: { start: 1, end: 2 },
        },
      },
    ],
  }
}

function modelWithContext(context: number) {
  return { ...model, limit: { ...model.limit, context } } as Provider.Model
}

function modelWithID(id: string, context: number) {
  return { ...model, api: { ...model.api, id }, limit: { ...model.limit, context } } as Provider.Model
}

function resolve(
  messages: SessionV1.WithParts[],
  options: { toolWhitelist?: readonly string[]; model?: Provider.Model; session?: Session.Info } = {},
) {
  return SessionTools.resolve({
    agent,
    model: options.model ?? model,
    session: options.session ?? ({ id: sessionID, permission: [] } as unknown as Session.Info),
    processor,
    bypassAgentCheck: false,
    messages,
    promptOps: {} as never,
    toolWhitelist: options.toolWhitelist,
  })
}

const ENV_KEYS = ["HORDECODE_MCP_TOOL_SEARCH", "OPENCODE_MCP_TOOL_SEARCH"] as const
const savedEnv = new Map<string, string | undefined>()

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
  resetMcpToolSearchDeferral()
  treeParents.clear()
  mcpToolMap = mcpTools
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  savedEnv.clear()
  mcpToolMap = mcpTools
})

function executeSearch(tools: Record<string, any>, query: string) {
  const execute = tools.mcp_tool_search?.execute
  if (!execute) throw new Error("mcp_tool_search has no execute")
  return Effect.map(
    Effect.promise(() =>
      execute(
        { query },
        {
          toolCallId: "call_mcp_tool_search",
          abortSignal: new AbortController().signal,
          messages: [],
        },
      ),
    ),
    (result) => result as { metadata: { matchedTools: string[] } },
  )
}

beforeAll(async () => {
  searchTool = await Effect.runPromise(
    Effect.gen(function* () {
      const info = yield* McpToolSearchTool
      return yield* Tool.init(info)
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(Truncate.Service, {
            output: (text: string) => Effect.succeed({ content: text, truncated: false as const }),
          }),
          Layer.mock(Agent.Service, { get: () => Effect.succeed(agent) }),
        ),
      ),
    ),
  )
})

it.effect("offers view_image only to a model that takes images", () =>
  Effect.gen(function* () {
    const seeing = { ...model, capabilities: { input: { image: true } } } as Provider.Model
    expect((yield* resolve([], { model: seeing })).view_image).toBeDefined()
    expect((yield* resolve([])).view_image).toBeUndefined()
  }),
)

it.effect("defers MCP tools until mcp_tool_search matches them", () =>
  Effect.gen(function* () {
    const first = yield* resolve([])
    expect(first[MCP_TOOL_NAME]).toBeUndefined()
    expect(first.mcp_tool_search).toBeDefined()
    expect(first.mcp_tool_search.description).toContain("Connected servers and their tools")

    const execute = first.mcp_tool_search.execute
    if (!execute) throw new Error("mcp_tool_search has no execute")
    const runSearch = (query: string) =>
      Effect.map(
        Effect.promise(() =>
          execute(
            { query },
            {
              toolCallId: "call_mcp_tool_search",
              abortSignal: new AbortController().signal,
              messages: [],
            },
          ),
        ),
        (result) => result as { metadata: { matchedTools: string[] } },
      )

    const matched = yield* runSearch("greeting text")
    expect(matched.metadata.matchedTools).toContain(MCP_TOOL_NAME)

    const second = yield* resolve([completedSearchPart(matched.metadata)])
    expect(second[MCP_TOOL_NAME]).toBeDefined()
    expect(asSchema(second[MCP_TOOL_NAME].inputSchema!).jsonSchema).toMatchObject({
      properties: { name: { type: "string" } },
    })

    const missed = yield* runSearch("quantum chromodynamics")
    expect(missed.metadata.matchedTools).toEqual([])

    const third = yield* resolve([completedSearchPart(missed.metadata)])
    expect(third[MCP_TOOL_NAME]).toBeUndefined()
  }),
)

it.effect("never mode keeps all MCP schemas always-on", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "false"
    const tools = yield* resolve([])
    expect(tools[MCP_TOOL_NAME]).toBeDefined()
    expect(tools[OTHER_MCP_TOOL_NAME]).toBeDefined()
    expect(tools.mcp_tool_search).toBeUndefined()
  }),
)

it.effect("auto under the threshold keeps MCP schemas and hides the search tool", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto"
    const tools = yield* resolve([], { model: modelWithContext(10_000_000) })
    expect(tools[MCP_TOOL_NAME]).toBeDefined()
    expect(tools[OTHER_MCP_TOOL_NAME]).toBeDefined()
    expect(tools.mcp_tool_search).toBeUndefined()
  }),
)

it.effect("auto mode defers over the threshold and keeps schemas under it", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto"

    const over = yield* resolve([], { model: modelWithContext(1) })
    expect(over[MCP_TOOL_NAME]).toBeUndefined()
    expect(over[OTHER_MCP_TOOL_NAME]).toBeUndefined()
    expect(over.mcp_tool_search).toBeDefined()

    resetMcpToolSearchDeferral()
    const under = yield* resolve([], { model: modelWithContext(10_000_000) })
    expect(under[MCP_TOOL_NAME]).toBeDefined()
    expect(under[OTHER_MCP_TOOL_NAME]).toBeDefined()
  }),
)

it.effect("a GPT model forces always mode regardless of the configured auto value", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto"

    const under = yield* resolve([], { model: modelWithID("gpt-5-codex", 10_000_000) })
    expect(under.mcp_tool_search).toBeDefined()
    expect(under[MCP_TOOL_NAME]).toBeUndefined()
    expect(under[OTHER_MCP_TOOL_NAME]).toBeUndefined()

    resetMcpToolSearchDeferral()
    const over = yield* resolve([], { model: modelWithID("gpt-5-codex", 1) })
    expect(over.mcp_tool_search).toBeDefined()
    expect(over[MCP_TOOL_NAME]).toBeUndefined()
    expect(over[OTHER_MCP_TOOL_NAME]).toBeUndefined()

    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "false"
    resetMcpToolSearchDeferral()
    const disabled = yield* resolve([], { model: modelWithID("gpt-5-codex", 10_000_000) })
    expect(disabled.mcp_tool_search).toBeDefined()
    expect(disabled[MCP_TOOL_NAME]).toBeUndefined()
  }),
)

it.effect("gpt-oss models stay on the configured auto path", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto"

    const under = yield* resolve([], { model: modelWithID("gpt-oss-120b", 10_000_000) })
    expect(under.mcp_tool_search).toBeUndefined()
    expect(under[MCP_TOOL_NAME]).toBeDefined()
    expect(under[OTHER_MCP_TOOL_NAME]).toBeDefined()

    resetMcpToolSearchDeferral()
    const over = yield* resolve([], { model: modelWithID("gpt-oss-120b", 1) })
    expect(over.mcp_tool_search).toBeDefined()
    expect(over[MCP_TOOL_NAME]).toBeUndefined()
    expect(over[OTHER_MCP_TOOL_NAME]).toBeUndefined()
  }),
)

it.effect("auto stays deferred after a size-only deferral on the same session", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto"

    const first = yield* resolve([], { model: modelWithContext(1) })
    expect(first[MCP_TOOL_NAME]).toBeUndefined()
    expect(first[OTHER_MCP_TOOL_NAME]).toBeUndefined()
    expect(first.mcp_tool_search).toBeDefined()

    const second = yield* resolve([], { model: modelWithContext(10_000_000) })
    expect(second[MCP_TOOL_NAME]).toBeUndefined()
    expect(second[OTHER_MCP_TOOL_NAME]).toBeUndefined()
    expect(second.mcp_tool_search).toBeDefined()
  }),
)

it.effect("a fork child shares the tree root's defer decision and loaded MCP tools", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto"
    const parentSession = { id: treeParentID, permission: [] } as unknown as Session.Info
    const childID = SessionID.make("ses_mcp_tool_search_tree_child")
    treeParents.set(childID, treeParentID)
    const childSession = { id: childID, parentID: treeParentID, permission: [] } as unknown as Session.Info

    const first = yield* resolve([], { session: parentSession, model: modelWithContext(1) })
    expect(first[MCP_TOOL_NAME]).toBeUndefined()
    expect(first.mcp_tool_search).toBeDefined()
    const execute = first.mcp_tool_search.execute
    if (!execute) throw new Error("mcp_tool_search has no execute")
    const matched = (yield* Effect.map(
      Effect.promise(() =>
        execute(
          { query: "greeting text" },
          {
            toolCallId: "call_mcp_tool_search",
            abortSignal: new AbortController().signal,
            messages: [],
          },
        ),
      ),
      (result) => result as { metadata: { matchedTools: string[] } },
    ))
    expect(matched.metadata.matchedTools).toContain(MCP_TOOL_NAME)

    const parentLoaded = yield* resolve([completedSearchPart(matched.metadata)], {
      session: parentSession,
      model: modelWithContext(1),
    })
    expect(parentLoaded[MCP_TOOL_NAME]).toBeDefined()

    // A wide context would turn deferral off on its own; only the root state
    // keeps the child's tool prefix identical to the parent's.
    const child = yield* resolve([], { session: childSession, model: modelWithContext(10_000_000) })
    expect(child.mcp_tool_search).toBeDefined()
    expect(child[MCP_TOOL_NAME]).toBeDefined()
    expect(child[OTHER_MCP_TOOL_NAME]).toBeUndefined()
  }),
)

it.effect("child sessions share one root entry instead of growing per child", () =>
  Effect.gen(function* () {
    const parentSession = { id: treeParentID, permission: [] } as unknown as Session.Info
    yield* resolve([], { session: parentSession })
    expect(mcpToolSearchDeferralSize()).toBe(1)

    for (let index = 0; index < 5; index++) {
      const childID = SessionID.make(`ses_mcp_tool_search_tree_bulk_${index}`)
      treeParents.set(childID, treeParentID)
      yield* resolve([], {
        session: { id: childID, parentID: treeParentID, permission: [] } as unknown as Session.Info,
      })
    }
    expect(mcpToolSearchDeferralSize()).toBe(1)
  }),
)

it.effect("auto:N and the env value are read at resolve time", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto:0"
    const zero = yield* resolve([])
    expect(zero[MCP_TOOL_NAME]).toBeUndefined()
    expect(zero[OTHER_MCP_TOOL_NAME]).toBeUndefined()

    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto:100"
    resetMcpToolSearchDeferral()
    const hundred = yield* resolve([])
    expect(hundred[MCP_TOOL_NAME]).toBeDefined()
    expect(hundred[OTHER_MCP_TOOL_NAME]).toBeDefined()
  }),
)

it.effect("auto stays deferred once a search part is present", () =>
  Effect.gen(function* () {
    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "auto"
    const tools = yield* resolve([completedSearchPart({ matchedTools: [MCP_TOOL_NAME] })], {
      model: modelWithContext(10_000_000),
    })
    expect(tools[MCP_TOOL_NAME]).toBeDefined()
    expect(tools[OTHER_MCP_TOOL_NAME]).toBeUndefined()
  }),
)

it.effect("OPENCODE_MCP_TOOL_SEARCH is the fallback and HORDECODE wins", () =>
  Effect.gen(function* () {
    process.env["OPENCODE_MCP_TOOL_SEARCH"] = "false"
    const fallback = yield* resolve([])
    expect(fallback[MCP_TOOL_NAME]).toBeDefined()
    expect(fallback[OTHER_MCP_TOOL_NAME]).toBeDefined()

    process.env["HORDECODE_MCP_TOOL_SEARCH"] = "true"
    const precedence = yield* resolve([])
    expect(precedence[MCP_TOOL_NAME]).toBeUndefined()
    expect(precedence[OTHER_MCP_TOOL_NAME]).toBeUndefined()
  }),
)

it.effect("whitelist filters the searchable MCP catalog", () =>
  Effect.gen(function* () {
    const tools = yield* resolve([], { toolWhitelist: [MCP_TOOL_NAME] })

    const allowed = yield* executeSearch(tools, "greeting text")
    expect(allowed.metadata.matchedTools).toContain(MCP_TOOL_NAME)

    const denied = yield* executeSearch(tools, "internal secret ledger privileged migrations")
    expect(denied.metadata.matchedTools).not.toContain(OTHER_MCP_TOOL_NAME)
    expect(denied.metadata.matchedTools).toEqual([])
  }),
)
