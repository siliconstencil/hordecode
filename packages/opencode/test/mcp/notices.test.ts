import { beforeEach, expect, test } from "bun:test"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Notice } from "@opencode-ai/core/notice"
import { Effect, Layer } from "effect"
import { NoticeNode } from "../../src/effect/notice-node"
import { MCP } from "../../src/mcp/index"
import { testEffect } from "../lib/effect"

const calls: Array<{ kind: "note" | "recovered"; key: string; enabled: boolean; message: string }> = []
const fakeNotice = Notice.Service.of({
  note: (key, options) =>
    Effect.sync(() => {
      calls.push({ kind: "note", key, enabled: options.enabled, message: options.message })
    }),
  recovered: (key, options) =>
    Effect.sync(() => {
      calls.push({ kind: "recovered", key, enabled: options.enabled, message: options.message })
    }),
})
const noticeLayer = Layer.succeed(Notice.Service, fakeNotice)
const it = testEffect(LayerNode.compile(MCP.node, [[NoticeNode, noticeLayer]]))

const remote = (url: string, timeout?: number) => ({ type: "remote" as const, url, oauth: false as const, timeout })

const okServer = Effect.acquireRelease(
  Effect.promise(async () => {
    const protocol = new Server({ name: "mcp-notice", version: "1.0.0" }, { capabilities: { tools: {} } })
    protocol.setRequestHandler(ListToolsRequestSchema, () => Promise.resolve({ tools: [] }))
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: true,
    })
    await protocol.connect(transport)
    return Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (request) => transport.handleRequest(request) })
  }),
  (http) => Effect.promise(() => http.stop(true)),
)

beforeEach(() => {
  calls.length = 0
})

it.instance("failed remote add notes mcp:<server> with enabled from config", () =>
  Effect.gen(function* () {
    const server = yield* Effect.acquireRelease(
      Effect.sync(() => Bun.serve({ port: 0, fetch: () => new Response("unavailable", { status: 503 }) })),
      (http) => Effect.promise(() => http.stop(true)),
    )
    const mcp = yield* MCP.Service
    yield* mcp.add("unavailable", remote(server.url.toString(), 500))
    expect(calls).toContainEqual(
      expect.objectContaining({
        kind: "note",
        key: "mcp:unavailable",
        enabled: true,
      }),
    )
  }),
)

it.instance(
  "notices false passes enabled=false on failure and recovery",
  () =>
    Effect.gen(function* () {
      const server = yield* Effect.acquireRelease(
        Effect.sync(() => Bun.serve({ port: 0, fetch: () => new Response("unavailable", { status: 503 }) })),
        (http) => Effect.promise(() => http.stop(true)),
      )
      const mcp = yield* MCP.Service
      yield* mcp.add("off", remote(server.url.toString(), 500))
      expect(calls.some((call) => call.key === "mcp:off" && call.enabled === false)).toBe(true)
    }),
  { config: { notices: false } },
)

it.instance("successful add emits a recovery note for the server", () =>
  Effect.gen(function* () {
    const http = yield* okServer
    const mcp = yield* MCP.Service
    yield* mcp.add("ok", remote(http.url.toString()))
    expect(calls).toContainEqual(
      expect.objectContaining({
        kind: "recovered",
        key: "mcp:ok",
        enabled: true,
      }),
    )
  }),
)
