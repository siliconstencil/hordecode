import { expect } from "bun:test"
import path from "node:path"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { Effect } from "effect"
import { MCP } from "../../src/mcp/index"
import { pollWithTimeout, testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(MCP.node))
const fixture = path.join(import.meta.dir, "../fixture/mcp-reconnect-stdio.ts")

it.instance(
  "a status request does not wait for a server that never answers",
  () =>
    Effect.gen(function* () {
      const mcp = yield* MCP.Service
      const start = Date.now()
      expect((yield* mcp.status({ wait: false })).never).toEqual({ status: "pending" })
      yield* pollWithTimeout(
        mcp.status({ wait: false }).pipe(Effect.map((all) => (all.good?.status === "connected" ? all : undefined))),
        "the good server was held back",
        "5 seconds",
      )
      yield* mcp.disconnect("good")
      yield* mcp.connect("good")
      expect((yield* mcp.status({ wait: false })).good?.status).toBe("connected")
      expect(Date.now() - start).toBeLessThan(5_000)
      expect((yield* mcp.status()).never?.status).toBe("failed")
    }),
  {
    config: {
      mcp: {
        never: { type: "local", command: ["sleep", "60"], timeout: { startup: 6_000 } },
        good: { type: "local", command: [process.execPath, fixture], environment: { MCP_LOG_FILE: "mcp.log", MCP_BLOCK_FILE: "mcp.block" } },
      },
    } as any,
  },
  20_000,
)

const serve = (port: number) => {
  return Bun.serve({
    port,
    hostname: "127.0.0.1",
    async fetch(request) {
      const server = new McpServer({ name: "remote", version: "1" })
      server.registerTool("ping", { description: "ping" }, async () => ({ content: [{ type: "text", text: "pong" }] }))
      const each = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      await server.connect(each)
      return each.handleRequest(request)
    },
  })
}

it.instance(
  "a remote server that died is noticed when its status is asked, and comes back on its own",
  () =>
    Effect.gen(function* () {
      const mcp = yield* MCP.Service
      const first = serve(0)
      const port = first.port!
      yield* mcp.add("remote", { type: "remote", url: `http://127.0.0.1:${port}/mcp`, oauth: false })
      const now = Date.now
      const status = mcp.status({ wait: false }).pipe(Effect.map((all) => all.remote?.status))
      expect(yield* status).toBe("connected")
      yield* Effect.promise(() => first.stop(true))
      yield* Effect.addFinalizer(() => Effect.sync(() => void (Date.now = now)))
      Date.now = () => now() + 60_000
      expect(yield* status).toBe("failed")
      const second = serve(port)
      yield* Effect.addFinalizer(() => Effect.promise(() => second.stop(true)))
      yield* pollWithTimeout(status.pipe(Effect.map((s) => (s === "connected" ? s : undefined))), "did not come back", "10 seconds")
    }),
  {},
  30_000,
)

it.instance(
  "a remote server that was down at the start is connected when it comes up later",
  () =>
    Effect.gen(function* () {
      const mcp = yield* MCP.Service
      const free = serve(0)
      const port = free.port!
      yield* Effect.promise(() => free.stop(true))
      yield* mcp.add("late", { type: "remote", url: `http://127.0.0.1:${port}/mcp`, oauth: false })
      const status = mcp.status({ wait: false }).pipe(Effect.map((all) => all.late?.status))
      expect(yield* status).toBe("failed")
      const second = serve(port)
      yield* Effect.addFinalizer(() => Effect.promise(() => second.stop(true)))
      // Within the first minute nothing is tried.
      yield* Effect.sleep("300 millis")
      expect(yield* status).toBe("failed")
      const now = Date.now
      yield* Effect.addFinalizer(() => Effect.sync(() => void (Date.now = now)))
      Date.now = () => now() + 61_000
      yield* mcp.tools()
      yield* pollWithTimeout(status.pipe(Effect.map((s) => (s === "connected" ? s : undefined))), "did not come back", "10 seconds")
      expect(Object.keys(yield* mcp.tools()).some((name) => name.includes("ping"))).toBe(true)
    }),
  {},
  30_000,
)
