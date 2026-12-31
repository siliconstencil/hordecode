import { expect } from "bun:test"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js"
import { Effect } from "effect"
import { Command } from "../../src/command"
import { MCP } from "../../src/mcp"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([MCP.node, Command.node])))

const serve = () =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const server = new McpServer({ name: "remote", version: "1" })
      server.registerPrompt("greet", { description: "say hello" }, () => ({
        messages: [{ role: "user", content: { type: "text", text: "hello" } }],
      }))
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      await server.connect(transport)
      return transport.handleRequest(request)
    },
  })

it.instance(
  "the command list does not wait for a silent MCP server and gains the prompts of a server that comes later",
  () =>
    Effect.gen(function* () {
      const command = yield* Command.Service
      const mcp = yield* MCP.Service
      const names = (wait: boolean) => command.list({ wait }).pipe(Effect.map((all) => all.map((item) => item.name)))
      const start = Date.now()
      expect(yield* names(false)).toContain("init")
      expect((yield* command.get("init"))?.name).toBe("init")
      expect(Date.now() - start).toBeLessThan(3_000)

      const server = serve()
      yield* Effect.addFinalizer(() => Effect.promise(() => server.stop(true)))
      yield* mcp.add("late", { type: "remote", url: `http://127.0.0.1:${server.port}/mcp`, oauth: false })
      const added = (yield* names(false)).find((name) => name.includes("greet"))
      expect(added).toBeDefined()
      expect((yield* command.get(added!))?.source).toBe("mcp")
      expect(yield* names(true)).toContain(added!)
    }),
  { config: { mcp: { never: { type: "local", command: ["sleep", "60"], timeout: { startup: 6_000 } } } } as any },
  20_000,
)
