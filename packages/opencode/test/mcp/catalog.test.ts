import { describe, expect, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  isJSONRPCNotification,
} from "@modelcontextprotocol/sdk/types.js"
import { McpCatalog } from "@/mcp/catalog"
import { DEFAULT_TIMEOUTS, resolve } from "@/mcp/timeout"
import { Effect } from "effect"

const options = { toolCallId: "call_mcp", abortSignal: new AbortController().signal } as any

async function connectTimeoutServer(behavior: "progress" | "silent" | "answer") {
  const server = new Server({ name: "catalog-timeout", version: "1.0.0" }, { capabilities: { tools: {} } })
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    if (behavior === "answer") return { content: [{ type: "text", text: "ok" }] }
    if (behavior === "silent") {
      await new Promise<void>((resolve) => {
        if (extra.signal.aborted) return resolve()
        extra.signal.addEventListener("abort", () => resolve(), { once: true })
      })
      return { content: [] }
    }
    const progressToken = request.params._meta?.progressToken
    let progress = 0
    while (!extra.signal.aborted) {
      if (progressToken !== undefined) {
        await extra
          .sendNotification({
            method: "notifications/progress",
            params: { progressToken, progress: ++progress, total: 1_000_000 },
          })
          .catch(() => {})
      }
      await Bun.sleep(5)
    }
    return { content: [] }
  })

  const client = new Client({ name: "catalog-timeout-test", version: "1.0.0" })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)])
  const cancelled: unknown[] = []
  const original = serverTransport.onmessage
  serverTransport.onmessage = (message, ...rest) => {
    if (isJSONRPCNotification(message) && message.method === "notifications/cancelled") {
      cancelled.push(message.params)
    }
    original?.(message, ...rest)
  }
  return {
    client,
    cancelled,
    close: () => Promise.all([client.close(), server.close()]),
  }
}

async function rejectionOf(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error("expected promise to reject")
}

async function waitForCancel(cancelled: unknown[]) {
  const deadline = Date.now() + 1_000
  while (cancelled.length === 0 && Date.now() < deadline) await Bun.sleep(5)
}

function clientReturning(result: unknown) {
  return {
    callTool: async () => result,
  } as unknown as Client
}

function mcpTool() {
  return {
    name: "screenshot",
    description: "Take a screenshot",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  } as any
}

describe("McpCatalog.convertTool", () => {
  test("preserves content when structuredContent is also present", async () => {
    const content = [{ type: "image" as const, mimeType: "image/png", data: "AAAA" }]
    const structuredContent = { image: { mimeType: "image/png", data: "AAAA" } }
    const converted = McpCatalog.convertTool(
      mcpTool(),
      clientReturning({ content, structuredContent }),
      "fixture",
      DEFAULT_TIMEOUTS,
    )

    const output = await converted.execute?.({}, options)

    expect(output).toMatchObject({ content, structuredContent })
  })

  test("falls back to structuredContent only when content is absent", async () => {
    const structuredContent = { results: [{ title: "one" }] }
    const converted = McpCatalog.convertTool(
      mcpTool(),
      clientReturning({ content: [], structuredContent }),
      "fixture",
      DEFAULT_TIMEOUTS,
    )

    const output = await converted.execute?.({}, options)

    expect(output).toMatchObject({
      structuredContent,
      content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    })
  })
})

describe("McpCatalog.callTool", () => {
  test("execution wall stops progress forever and cancels the server", async () => {
    const harness = await connectTimeoutServer("progress")
    try {
      const started = Date.now()
      const error = await rejectionOf(
        McpCatalog.callTool(
          harness.client,
          "slow",
          {},
          { server: "fixture", tool: "slow", idle: 100, execution: 300 },
        ),
      )
      const elapsed = Date.now() - started

      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toBe(
        "MCP tool fixture.slow timed out: execution 300ms (mcp.fixture.timeout.execution)",
      )
      expect(elapsed).toBeGreaterThanOrEqual(240)
      expect(elapsed).toBeLessThan(1_000)
      await waitForCancel(harness.cancelled)
      expect(harness.cancelled.length).toBeGreaterThan(0)
    } finally {
      await harness.close()
    }
  })

  test("silent hang rejects with the idle timeout", async () => {
    const harness = await connectTimeoutServer("silent")
    try {
      const started = Date.now()
      const error = await rejectionOf(
        McpCatalog.callTool(
          harness.client,
          "quiet",
          {},
          { server: "fixture", tool: "quiet", idle: 40, execution: 2_000 },
        ),
      )
      const elapsed = Date.now() - started

      expect((error as Error).message).toBe(
        "MCP tool fixture.quiet timed out: idle 40ms (mcp.fixture.timeout.idle)",
      )
      expect(elapsed).toBeGreaterThanOrEqual(20)
      expect(elapsed).toBeLessThan(1_000)
      await waitForCancel(harness.cancelled)
      expect(harness.cancelled.length).toBeGreaterThan(0)
    } finally {
      await harness.close()
    }
  })

  test("progress keeps the idle window alive but the execution wall still fires", async () => {
    const harness = await connectTimeoutServer("progress")
    try {
      const started = Date.now()
      const error = await rejectionOf(
        McpCatalog.callTool(
          harness.client,
          "chatty",
          {},
          { server: "fixture", tool: "chatty", idle: 100, execution: 300 },
        ),
      )
      const elapsed = Date.now() - started

      expect((error as Error).message).toBe(
        "MCP tool fixture.chatty timed out: execution 300ms (mcp.fixture.timeout.execution)",
      )
      expect(elapsed).toBeGreaterThanOrEqual(240)
      expect(elapsed).toBeLessThan(1_000)
      await waitForCancel(harness.cancelled)
      expect(harness.cancelled.length).toBeGreaterThan(0)
    } finally {
      await harness.close()
    }
  })

  test("caller abort reports the original abort reason instead of a timeout", async () => {
    const harness = await connectTimeoutServer("progress")
    try {
      const controller = new AbortController()
      const reason = new Error("turn cancelled")
      const pending = McpCatalog.callTool(
        harness.client,
        "slow",
        {},
        { server: "fixture", tool: "slow", signal: controller.signal, idle: 5_000, execution: 5_000 },
      )
      setTimeout(() => controller.abort(reason), 30)
      const error = await rejectionOf(pending)

      expect(error).toBe(reason)
      expect((error as Error).message).not.toContain("timed out")
    } finally {
      await harness.close()
    }
  })

  test("completes normally without timeout when the server answers", async () => {
    const harness = await connectTimeoutServer("answer")
    try {
      const result = await McpCatalog.callTool(
        harness.client,
        "fast",
        {},
        { server: "fixture", tool: "fast", idle: 40, execution: 150 },
      )
      expect(result).toEqual({ content: [{ type: "text", text: "ok" }] })
    } finally {
      await harness.close()
    }
  })

  test("convertTool uses the shared bounded call and names server and tool", async () => {
    const harness = await connectTimeoutServer("silent")
    try {
      const converted = McpCatalog.convertTool(
        mcpTool(),
        harness.client,
        "screens",
        resolve({ idle: 40, execution: 2_000 }),
      )
      const error = await rejectionOf(Promise.resolve(converted.execute?.({}, options)))
      expect((error as Error).message).toBe(
        "MCP tool screens.screenshot timed out: idle 40ms (mcp.screens.timeout.idle)",
      )
    } finally {
      await harness.close()
    }
  })
})

test("preserves output schema validation across paginated tool discovery", async () => {
  const server = new Server({ name: "pagination", version: "1.0.0" }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, ({ params }) =>
    Promise.resolve(
      params?.cursor === "page-2"
        ? {
            tools: [
              {
                name: "second",
                inputSchema: { type: "object" },
                outputSchema: {
                  type: "object",
                  properties: { value: { type: "number" } },
                  required: ["value"],
                },
              },
            ],
          }
        : {
            tools: [
              {
                name: "first",
                inputSchema: { type: "object" },
                outputSchema: {
                  type: "object",
                  properties: { value: { type: "string" } },
                  required: ["value"],
                },
              },
            ],
            nextCursor: "page-2",
          },
    ),
  )
  server.setRequestHandler(CallToolRequestSchema, ({ params }) =>
    Promise.resolve({
      content: [],
      structuredContent: { value: params.name === "first" ? 42 : 1 },
    }),
  )

  const client = new Client({ name: "pagination-test", version: "1.0.0" })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)])

  try {
    const tools = await Effect.runPromise(McpCatalog.defs(client))
    expect(tools?.map((tool) => tool.name)).toEqual(["first", "second"])
    await expect(client.callTool({ name: "first", arguments: {} })).rejects.toThrow(
      "Structured content does not match the tool's output schema",
    )
  } finally {
    await Promise.all([client.close(), server.close()])
  }
})
