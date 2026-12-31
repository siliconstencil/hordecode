// Upstream opencode 2.2.5 packages/core/src/mcp/client.ts:35-38 and
// packages/schema/src/mcp.ts:7-17 define per-server timeout objects {startup, catalog, execution};
// Hordecode adds a progress-reset idle window, accepts deprecated request as an alias for execution,
// and maps legacy experimental.mcp_timeout to catalog and execution.

export type Limit = "startup" | "catalog" | "idle" | "execution"

export interface Timeouts {
  startup: number
  catalog: number
  idle: number
  execution: number
}

export interface TimeoutObject {
  startup?: number
  catalog?: number
  idle?: number
  execution?: number
  // Deprecated alias for execution.
  request?: number
}

export type TimeoutInput = number | TimeoutObject | undefined

export const DEFAULT_TIMEOUTS: Timeouts = {
  startup: 30_000,
  catalog: 30_000,
  idle: 60_000,
  execution: 3_600_000,
}

export function resolve(input: TimeoutInput, legacy?: number): Timeouts {
  const value = typeof input === "number" ? { idle: input } : input
  return {
    startup: value?.startup ?? DEFAULT_TIMEOUTS.startup,
    catalog: value?.catalog ?? legacy ?? DEFAULT_TIMEOUTS.catalog,
    idle: value?.idle ?? DEFAULT_TIMEOUTS.idle,
    // Explicit execution wins over deprecated request, which wins over legacy/default.
    execution: value?.execution ?? value?.request ?? legacy ?? DEFAULT_TIMEOUTS.execution,
  }
}

export function format(_limit: Limit, ms: number): string {
  if (ms >= 3_600_000 && ms % 60_000 === 0) return `${ms / 60_000}m`
  if (ms >= 1_000 && ms % 1_000 === 0) return `${ms / 1_000}s`
  return `${ms}ms`
}

export function configKey(server: string, limit: Limit): string {
  return `mcp.${server}.timeout.${limit}`
}

export function toolTimeout(server: string, tool: string, limit: Limit, ms: number): Error {
  return new Error(
    `MCP tool ${server}.${tool} timed out: ${limit} ${format(limit, ms)} (${configKey(server, limit)})`,
  )
}

export function serverTimeout(server: string, limit: Limit, ms: number): Error {
  return new Error(
    `MCP server ${server} timed out: ${limit} ${format(limit, ms)} (${configKey(server, limit)})`,
  )
}

export * as McpTimeout from "./timeout"
