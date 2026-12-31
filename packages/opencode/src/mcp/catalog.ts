import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import {
  CallToolResultSchema,
  ListToolsResultSchema,
  ErrorCode,
  McpError,
  ToolSchema,
  type CallToolResult,
  type Tool as MCPToolDef,
} from "@modelcontextprotocol/sdk/types.js"
import { dynamicTool, jsonSchema, type JSONSchema7, type Tool } from "ai"
import { Effect } from "effect"
import { DEFAULT_TIMEOUTS, toolTimeout, type Timeouts } from "./timeout"

const DEFAULT_TIMEOUT = 30_000
const MAX_LIST_PAGES = 1_000

const TolerantListToolsResultSchema = ListToolsResultSchema.extend({
  tools: ToolSchema.omit({ outputSchema: true }).array(),
})

export async function paginate<T, R extends { nextCursor?: string }>(
  list: (cursor?: string) => Promise<R>,
  items: (result: R) => T[],
) {
  const result: T[] = []
  const cursors = new Set<string>()
  let cursor: string | undefined

  for (let page = 0; page < MAX_LIST_PAGES; page++) {
    const page = await list(cursor)
    result.push(...items(page))
    if (page.nextCursor === undefined) return result
    if (cursors.has(page.nextCursor)) throw new Error(`MCP list returned duplicate cursor: ${page.nextCursor}`)
    cursors.add(page.nextCursor)
    cursor = page.nextCursor
  }

  throw new Error(`MCP list exceeded ${MAX_LIST_PAGES} pages`)
}

export function defs(client: Client, timeout?: number) {
  return listTools(client, timeout ?? DEFAULT_TIMEOUT).pipe(Effect.catch(() => Effect.void))
}

// Upstream opencode 2.2.5 packages/core/src/mcp/client.ts:369-436 requests progress and
// bounds execution; Hordecode shares one helper across the native bridge and code-mode and names the limit
// and config key in the error.
export interface CallToolOptions {
  server: string
  tool: string
  signal?: AbortSignal
  idle: number
  execution: number
  /** Resolves the client at call time (mcp/index.ts liveClient); the one passed in may have dropped since. */
  live?: () => Promise<Client>
}

export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  options: CallToolOptions,
): Promise<CallToolResult> {
  const wall = AbortSignal.timeout(options.execution)
  const signal = options.signal ? AbortSignal.any([options.signal, wall]) : wall
  const target = options.live ? await options.live() : client
  // The wait for a reconnect may outlast the turn: a stopped turn must not send the call afterwards.
  options.signal?.throwIfAborted()
  try {
    return await target.callTool(
      { name, arguments: args },
      CallToolResultSchema,
      {
        resetTimeoutOnProgress: true,
        signal,
        timeout: options.idle,
        maxTotalTimeout: options.execution,
        // The MCP SDK only sends a progress token when this hook is present, enabling idle resets.
        onprogress: () => {},
      },
    )
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason ?? error
    if (wall.aborted) throw toolTimeout(options.server, options.tool, "execution", options.execution)
    if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
      if (error.message.includes("Maximum total timeout exceeded"))
        throw toolTimeout(options.server, options.tool, "execution", options.execution)
      throw toolTimeout(options.server, options.tool, "idle", options.idle)
    }
    // A repeat could run a write twice, so the model decides (opencode 2.5.0 mcp/index.ts does not repeat either).
    if (error instanceof McpError && error.code === ErrorCode.ConnectionClosed)
      throw new Error(
        `MCP server "${options.server}" closed the connection during "${options.tool}". The call may have taken effect and was not repeated; check before calling it again.`,
      )
    throw error
  }
}

export function convertTool(
  mcpTool: MCPToolDef,
  client: Client,
  server: string,
  timeouts: Timeouts = DEFAULT_TIMEOUTS,
  live?: () => Promise<Client>,
): Tool {
  const inputSchema: JSONSchema7 = {
    ...(mcpTool.inputSchema as JSONSchema7),
    type: "object",
    properties: (mcpTool.inputSchema.properties ?? {}) as JSONSchema7["properties"],
    additionalProperties: false,
  }

  return dynamicTool({
    description: mcpTool.description ?? "",
    inputSchema: jsonSchema(inputSchema),
    execute: async (args: unknown, options) => {
      const result = await callTool(
        client,
        mcpTool.name,
        (args || {}) as Record<string, unknown>,
        {
          server,
          tool: mcpTool.name,
          signal: options.abortSignal,
          idle: timeouts.idle,
          execution: timeouts.execution,
          live,
        },
      )
      if (result.isError)
        throw new Error(
          result.content
            .flatMap((item) => (item.type === "text" ? [item.text] : []))
            .filter((text) => text.trim())
            .join("\n\n") || "MCP tool returned an error",
        )
      if (result.content.length > 0 || result.structuredContent === undefined || result.structuredContent === null)
        return result
      return {
        ...result,
        content: [{ type: "text" as const, text: JSON.stringify(result.structuredContent) }],
      }
    },
  })
}

export function fetch<T extends { name: string }>(
  clientName: string,
  client: Client,
  list: (client: Client) => Promise<T[]>,
  label: string,
  key?: (item: T) => string,
) {
  return Effect.tryPromise({
    try: () => list(client),
    catch: (error) => error,
  }).pipe(
    Effect.tapError((error) =>
      Effect.logWarning(`failed to get ${label}`, {
        clientName,
        error: error instanceof Error ? error.message : String(error),
      }),
    ),
    Effect.map((items) => {
      const sanitizedClient = sanitize(clientName)
      // Escape both the separator and escape marker so `server:uri` keys remain unambiguous.
      const resourceClient = clientName.replaceAll("%", "%25").replaceAll(":", "%3A")
      return Object.fromEntries(
        items.map((item) => [
          key ? resourceClient + ":" + key(item) : sanitizedClient + ":" + sanitize(item.name),
          { ...item, client: clientName },
        ]),
      )
    }),
    Effect.orElseSucceed(() => undefined),
  )
}

export const sanitize = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "_")

/** The server part of a tool name. */
export const serverPrefix = (clientName: string) => sanitize(clientName)

export const toolName = (clientName: string, name: string) => serverPrefix(clientName) + "_" + sanitize(name)

export function prompts(client: Client, timeout?: number) {
  if (!client.getServerCapabilities()?.prompts) return Promise.resolve([])
  return paginate(
    (cursor) => client.listPrompts(cursor === undefined ? undefined : { cursor }, { timeout }),
    (result) => result.prompts,
  )
}

export function resources(client: Client, timeout?: number) {
  if (!client.getServerCapabilities()?.resources) return Promise.resolve([])
  return paginate(
    (cursor) => client.listResources(cursor === undefined ? undefined : { cursor }, { timeout }),
    (result) => result.resources,
  )
}

export function resourceTemplates(client: Client, timeout?: number) {
  if (!client.getServerCapabilities()?.resources) return Promise.resolve([])
  return paginate(
    (cursor) => client.listResourceTemplates(cursor === undefined ? undefined : { cursor }, { timeout }),
    (result) => result.resourceTemplates,
  )
}

function listTools(client: Client, timeout: number) {
  return Effect.tryPromise({
    try: () =>
      paginate(
        async (cursor) => {
          const params = cursor === undefined ? undefined : { cursor }
          try {
            return await client.listTools(params, { timeout })
          } catch (error) {
            if (!(error instanceof Error) || !isOutputSchemaValidationError(error)) throw error
            return client.request({ method: "tools/list", params }, TolerantListToolsResultSchema, { timeout })
          }
        },
        (result) => result.tools,
      ),
    catch: (error) => (error instanceof Error ? error : new Error(String(error))),
  })
}

function isOutputSchemaValidationError(error: Error) {
  return /can't resolve reference|resolves to more than one schema|outputSchema|schema.*reference|reference.*schema/i.test(
    error.message,
  )
}

export * as McpCatalog from "./catalog"
