import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { LLMRequestPrep } from "@/session/llm/request"
import { ProviderTransform } from "@/provider/transform"
import { tool as aiTool, jsonSchema, type Tool } from "ai"

const sessionID = "test-session-tool-cache"

const baseModel = (overrides: Record<string, any>) =>
  ({
    id: "anthropic/claude-sonnet-4",
    providerID: "anthropic",
    api: {
      id: "claude-sonnet-4",
      url: "https://api.anthropic.com",
      npm: "@ai-sdk/anthropic",
    },
    name: "Claude Sonnet 4",
    capabilities: {
      temperature: true,
      reasoning: false,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: 200_000, output: 8192 },
    status: "active",
    options: {},
    headers: {},
    ...overrides,
  }) as any

const makeTool = (description: string): Tool =>
  aiTool({
    description,
    inputSchema: jsonSchema({
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
    }),
  })

const prepare = (model: any, tools: Record<string, Tool>) =>
  Effect.runPromise(
    LLMRequestPrep.prepare({
      user: {
        id: "msg_user-test",
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: "test",
        model: { providerID: model.providerID, modelID: model.api.id },
      } as any,
      sessionID,
      model,
      agent: { name: "test", mode: "primary", options: {}, permission: [] } as any,
      system: [],
      messages: [{ role: "user", content: "Hello" }],
      tools,
      provider: { id: model.providerID, options: {} } as any,
      auth: undefined,
      plugin: {
        trigger: (_name: string, _input: unknown, output: unknown) => Effect.succeed(output),
        list: () => Effect.succeed([]),
        init: () => Effect.void,
      } as any,
      flags: { outputTokenMax: 32_000, client: "test" } as any,
      isWorkflow: false,
    }),
  )

const inputTools = () => ({ zeta: makeTool("Zeta tool"), alpha: makeTool("Alpha tool") })

const fullPrepare = (model: any) =>
  Effect.runPromise(
    LLMRequestPrep.prepare({
      user: {
        id: "msg_user-test",
        sessionID,
        role: "user",
        time: { created: Date.now() },
        agent: "test",
        model: { providerID: model.providerID, modelID: model.api.id },
      } as any,
      sessionID,
      model,
      agent: { name: "test", mode: "primary", options: {}, permission: [] } as any,
      system: [],
      prebuiltSystem: ["System prompt one", "System prompt two"],
      messages: [
        { role: "user", content: "Hello" },
        { role: "assistant", content: "Hi" },
        { role: "user", content: "Next" },
        { role: "assistant", content: "Sure" },
        { role: "user", content: "Last" },
      ],
      tools: inputTools(),
      provider: { id: model.providerID, options: {} } as any,
      auth: undefined,
      plugin: {
        trigger: (_name: string, _input: unknown, output: unknown) => Effect.succeed(output),
        list: () => Effect.succeed([]),
        init: () => Effect.void,
      } as any,
      flags: { outputTokenMax: 32_000, client: "test" } as any,
      isWorkflow: false,
    }),
  )

const markerKeys = ["anthropic", "openrouter", "bedrock", "openaiCompatible", "copilot", "alibaba"]

const hasMarker = (options: unknown) =>
  !!options &&
  typeof options === "object" &&
  markerKeys.some((key) => (options as Record<string, unknown>)[key] !== undefined)

const countMarkers = (messages: any[], tools: Record<string, Tool>) => {
  let count = 0
  for (const msg of messages) {
    if (hasMarker(msg.providerOptions)) count++
    if (Array.isArray(msg.content)) {
      for (const part of msg.content) if (hasMarker(part.providerOptions)) count++
    }
  }
  for (const tool of Object.values(tools)) if (hasMarker((tool as any).providerOptions)) count++
  return count
}

describe("LLMRequestPrep.prepare - tool cache breakpoint", () => {
  test("Anthropic marks only the last sorted tool with an ephemeral cache control", async () => {
    const result = await prepare(baseModel({}), inputTools())
    const names = Object.keys(result.tools)
    expect(names).toEqual(["alpha", "zeta"])
    expect((result.tools.zeta as any).providerOptions).toEqual({
      anthropic: { cacheControl: { type: "ephemeral" } },
    })
    expect((result.tools.alpha as any).providerOptions).toBeUndefined()
  })

  test("cachePromptTTL 1h reaches the tool marker for Anthropic and OpenRouter", async () => {
    const anthropic = await prepare(baseModel({ cachePromptTTL: "1h" }), inputTools())
    expect((anthropic.tools.zeta as any).providerOptions).toEqual({
      anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } },
    })

    const openrouter = await prepare(
      baseModel({
        id: "openrouter/anthropic/claude-sonnet-4",
        providerID: "openrouter",
        api: {
          id: "anthropic/claude-sonnet-4",
          url: "https://openrouter.ai/api/v1",
          npm: "@openrouter/ai-sdk-provider",
        },
        cachePromptTTL: "1h",
      }),
      inputTools(),
    )
    expect((openrouter.tools.zeta as any).providerOptions).toEqual({
      openrouter: { cacheControl: { type: "ephemeral", ttl: "1h" } },
    })
  })

  test("Bedrock marks the last sorted tool with a cache point", async () => {
    const result = await prepare(
      baseModel({
        id: "amazon-bedrock/us.anthropic.claude-sonnet-4-v1:0",
        providerID: "amazon-bedrock",
        api: {
          id: "us.anthropic.claude-sonnet-4-v1:0",
          url: "https://bedrock-runtime.us-east-1.amazonaws.com",
          npm: "@ai-sdk/amazon-bedrock",
        },
      }),
      inputTools(),
    )
    expect((result.tools.zeta as any).providerOptions).toEqual({
      bedrock: { cachePoint: { type: "default" } },
    })
    expect((result.tools.alpha as any).providerOptions).toBeUndefined()
  })

  test("OpenRouter non-Claude model does not get a tool cache marker", async () => {
    const result = await prepare(
      baseModel({
        id: "openrouter/meta-llama/llama-3.3-70b-instruct",
        providerID: "openrouter",
        api: {
          id: "meta-llama/llama-3.3-70b-instruct",
          url: "https://openrouter.ai/api/v1",
          npm: "@openrouter/ai-sdk-provider",
        },
      }),
      inputTools(),
    )
    expect((result.tools.zeta as any).providerOptions).toBeUndefined()
  })

  test("full Anthropic request stays within Anthropic's 4 cache breakpoints including the tool marker", async () => {
    const model = baseModel({})
    const prepared = await fullPrepare(model)
    const messages = ProviderTransform.message(prepared.messages, model, prepared.messageTransformOptions) as any[]
    expect(prepared.messages.filter((msg) => msg.role === "system")).toHaveLength(2)
    expect(countMarkers(messages, prepared.tools)).toBe(4)

    const systemWithMarkers = messages.filter((msg) => msg.role === "system" && hasMarker(msg.providerOptions))
    expect(systemWithMarkers).toHaveLength(1)
    expect(systemWithMarkers[0].content).toBe("System prompt two")
    const nonSystem = messages.filter((msg) => msg.role !== "system")
    expect(nonSystem.slice(-2).every((msg) => hasMarker(msg.providerOptions))).toBe(true)
    expect(nonSystem.slice(0, -2).some((msg) => hasMarker(msg.providerOptions))).toBe(false)
  })

  test("full OpenAI and DeepSeek requests carry zero cache markers", async () => {
    for (const model of [
      baseModel({
        id: "openai/gpt-5.2",
        providerID: "openai",
        api: { id: "gpt-5.2", url: "https://api.openai.com/v1", npm: "@ai-sdk/openai" },
      }),
      baseModel({
        id: "deepseek/deepseek-chat",
        providerID: "deepseek",
        api: { id: "deepseek-chat", url: "https://api.deepseek.com/v1", npm: "@ai-sdk/openai-compatible" },
      }),
    ]) {
      const prepared = await fullPrepare(model)
      const messages = ProviderTransform.message(prepared.messages, model, prepared.messageTransformOptions) as any[]
      expect(countMarkers(messages, prepared.tools)).toBe(0)
    }
  })

  test("OpenAI and DeepSeek tool payloads stay byte-identical to the pre-change wire shape", async () => {
    const openai = await prepare(
      baseModel({
        id: "openai/gpt-5.2",
        providerID: "openai",
        api: { id: "gpt-5.2", url: "https://api.openai.com/v1", npm: "@ai-sdk/openai" },
      }),
      inputTools(),
    )
    const deepseek = await prepare(
      baseModel({
        id: "deepseek/deepseek-chat",
        providerID: "deepseek",
        api: { id: "deepseek-chat", url: "https://api.deepseek.com/v1", npm: "@ai-sdk/openai-compatible" },
      }),
      inputTools(),
    )
    for (const tools of [openai.tools, deepseek.tools]) {
      expect((tools.zeta as any).providerOptions).toBeUndefined()
      expect((tools.alpha as any).providerOptions).toBeUndefined()
    }
    expect(JSON.stringify(openai.tools)).toBe(
      '{"alpha":{"description":"Alpha tool","inputSchema":{"jsonSchema":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}},"strict":false},"zeta":{"description":"Zeta tool","inputSchema":{"jsonSchema":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}},"strict":false}}',
    )
    expect(JSON.stringify(deepseek.tools)).toBe(
      '{"alpha":{"description":"Alpha tool","inputSchema":{"jsonSchema":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}},"zeta":{"description":"Zeta tool","inputSchema":{"jsonSchema":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}}}',
    )
  })
})
