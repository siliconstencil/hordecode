import { appendFileSync, existsSync } from "node:fs"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"

// Writes one line per start and per call. MCP_BLOCK_FILE: while this file exists the server exits at once.
const log = (line: string) => appendFileSync(process.env.MCP_LOG_FILE!, `${line}\n`)
log(`start ${process.pid}`)
if (process.env.MCP_BLOCK_FILE && existsSync(process.env.MCP_BLOCK_FILE)) process.exit(3)

const server = new Server({ name: "reconnect", version: "1.0.0" }, { capabilities: { tools: {}, resources: {} } })
server.setRequestHandler(ListToolsRequestSchema, () =>
  Promise.resolve({ tools: ["ping", "die"].map((name) => ({ name, inputSchema: { type: "object" as const } })) }),
)
server.setRequestHandler(CallToolRequestSchema, (request) => {
  log(`call ${request.params.name}`)
  if (request.params.name === "die") process.exit(1)
  return Promise.resolve({ content: [{ type: "text" as const, text: `pong ${process.pid}` }] })
})
await server.connect(new StdioServerTransport())
