import { beforeAll, expect } from "bun:test"
import { ModelV2 } from "@opencode-ai/core/model"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Agent } from "@/agent/agent"
import { McpCatalog } from "@/mcp/catalog"
import { MCP } from "@/mcp"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { Provider } from "@/provider/provider"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Session } from "@/session/session"
import { MessageID, PartID, SessionID } from "@/session/schema"
import { SessionProcessor } from "@/session/processor"
import { SessionTools } from "@/session/tools"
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
const messageID = MessageID.ascending()
const SERVER = "fixtures"
const MCP_TOOL_NAME = McpCatalog.toolName(SERVER, "get_text")

const agent: Agent.Info = {
  name: "build",
  mode: "primary",
  options: {},
  permission: [{ permission: "*", pattern: "*", action: "allow" }],
}

const model = {
  providerID: ProviderV2.ID.make("test"),
  api: { id: "test-model" },
} as Provider.Model

const toolDef: MCPToolDef = {
  name: "get_text",
  description: "Greet someone and return the greeting as text",
  inputSchema: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
}

const mcpTools: Record<string, MCP.McpTool> = {
  [MCP_TOOL_NAME]: { def: toolDef, client: {} as Client },
}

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
    tools: () => Effect.succeed(mcpTools),
    clients: () => Effect.succeed({}),
  }),
  RuntimeFlags.layer(),
  Layer.mock(ToolRegistry.Service, { tools: () => Effect.succeed([searchTool]) }),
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

function resolve(messages: SessionV1.WithParts[]) {
  return SessionTools.resolve({
    agent,
    model,
    session: { id: sessionID, permission: [] } as unknown as Session.Info,
    processor,
    bypassAgentCheck: false,
    messages,
    promptOps: {} as never,
  })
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

it.effect("defers MCP tools until mcp_tool_search matches them", () =>
  Effect.gen(function* () {
    const first = yield* resolve([])
    expect(first[MCP_TOOL_NAME]).toBeUndefined()
    expect(first.mcp_tool_search).toBeDefined()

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
