export * as ConfigMCP from "./mcp"

import { Schema } from "effect"
import { PositiveInt } from "../schema"

// Upstream opencode 2.5.0 packages/schema/src/mcp.ts:7-17 defines
// startup/catalog/execution; Hordecode adds idle (matching packages/core/src/v1/config/mcp.ts:8-27)
// and accepts deprecated request as an alias for execution.
export class Timeout extends Schema.Class<Timeout>("ConfigV2.MCP.Timeout")({
  startup: PositiveInt.pipe(Schema.optional).annotate({
    description: "Maximum time in milliseconds to establish and initialize the MCP server.",
  }),
  catalog: PositiveInt.pipe(Schema.optional).annotate({
    description: "Maximum time in milliseconds to wait for MCP discovery requests such as tools/list and prompts/list.",
  }),
  idle: PositiveInt.pipe(Schema.optional).annotate({
    description: "Maximum idle time in milliseconds between progress notifications for an MCP tool call.",
  }),
  execution: PositiveInt.pipe(Schema.optional).annotate({
    description: "Maximum total time in milliseconds to wait for MCP tool and prompt execution.",
  }),
  // Deprecated v2 alias for execution.
  request: PositiveInt.pipe(Schema.optional).annotate({
    description: "Deprecated alias for execution.",
  }),
}) {}

export class Local extends Schema.Class<Local>("ConfigV2.MCP.Local")({
  type: Schema.Literal("local"),
  command: Schema.String.pipe(Schema.Array),
  cwd: Schema.String.pipe(Schema.optional).annotate({
    description: "Working directory for the MCP server process. Relative paths resolve from the workspace directory.",
  }),
  environment: Schema.Record(Schema.String, Schema.String).pipe(Schema.optional),
  disabled: Schema.Boolean.pipe(Schema.optional),
  timeout: Timeout.pipe(Schema.optional),
}) {}

export class OAuth extends Schema.Class<OAuth>("ConfigV2.MCP.OAuth")({
  client_id: Schema.String.pipe(Schema.optional),
  client_secret: Schema.String.pipe(Schema.optional),
  scope: Schema.String.pipe(Schema.optional),
  callback_port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })).pipe(Schema.optional),
  redirect_uri: Schema.String.pipe(Schema.optional),
}) {}

export class Remote extends Schema.Class<Remote>("ConfigV2.MCP.Remote")({
  type: Schema.Literal("remote"),
  url: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String).pipe(Schema.optional),
  oauth: Schema.Union([OAuth, Schema.Literal(false)]).pipe(Schema.optional),
  disabled: Schema.Boolean.pipe(Schema.optional),
  timeout: Timeout.pipe(Schema.optional),
}) {}

export const Server = Schema.Union([Local, Remote]).pipe(Schema.toTaggedUnion("type"))

export class Info extends Schema.Class<Info>("ConfigV2.MCP")({
  timeout: Timeout.pipe(Schema.optional),
  servers: Schema.Record(Schema.String, Server).pipe(Schema.optional),
}) {}

// --- Reconciled additions ---

export type Origin = {
  type: "opencode" | "claude"
  source: string
}

// --- fromClaude (Claude Code MCP import, required by config.ts line 729) ---

import { isRecord } from "@opencode-ai/core/util/record"

const remoteTypes = new Set(["http", "streamable-http", "remote"])
const localTypes = new Set(["stdio", "local"])

// The schema accepts positive whole milliseconds only; another value would reject the whole config load.
function milliseconds(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined
}

function timeoutFromInput(input: unknown): Timeout | undefined {
  // Claude Code's per-server timeout caps the whole call, even with progress.
  if (!isRecord(input)) {
    const execution = milliseconds(input)
    return execution === undefined ? undefined : { execution }
  }
  // `request` is the deprecated alias of execution; execution wins, as in the v2 schema.
  const fields = { ...input, execution: input.execution ?? input.request }
  const timeout: { startup?: number; catalog?: number; idle?: number; execution?: number } = {}
  for (const key of ["startup", "catalog", "idle", "execution"] as const) {
    const value = milliseconds(fields[key as keyof typeof fields])
    if (value !== undefined) timeout[key] = value
  }
  return Object.keys(timeout).length ? timeout : undefined
}

export function fromClaude(name: string, input: unknown): { config: Local | Remote } | { warning: string } {
  if (!isRecord(input)) return { warning: `skipped Claude Code MCP server "${name}"; server config is not an object.` }

  if (input.type === "sse") {
    return { warning: `skipped Claude Code MCP server "${name}"; unsupported transport "sse".` }
  }

  if (input.args !== undefined && !Array.isArray(input.args)) {
    return { warning: `skipped Claude Code MCP server "${name}"; args is not an array.` }
  }

  const args = Array.isArray(input.args) ? input.args : []
  if (!args.every((item: unknown) => typeof item === "string")) {
    return { warning: `skipped Claude Code MCP server "${name}"; args must contain only strings.` }
  }

  const enabled = input.disabled === true ? false : input.enabled === false ? false : true
  // Follows MiMo 0.1.12 packages/opencode/src/config/mcp.ts:124; Claude Code writes env, not environment.
  // Hordecode-own: with both present every name is kept (environment wins), and a number or boolean value
  // becomes text instead of being dropped without a word.
  const envInput =
    isRecord(input.environment) || isRecord(input.env)
      ? { ...(isRecord(input.env) ? input.env : {}), ...(isRecord(input.environment) ? input.environment : {}) }
      : undefined
  const environment = envInput
    ? Object.fromEntries(
        Object.entries(envInput).flatMap(([key, value]) =>
          ["string", "number", "boolean"].includes(typeof value) ? [[key, String(value)]] : [],
        ),
      )
    : undefined
  // Claude Code's bare timeout caps the whole call, so it maps to
  // execution; an object maps field by field into the v2 timeout shape.
  const timeout = timeoutFromInput(input.timeout)
  const type = typeof input.type === "string" ? input.type : undefined

  if (typeof input.command === "string" && (!type || localTypes.has(type))) {
    return {
      config: {
        type: "local",
        command: [input.command, ...args],
        ...(environment && { environment }),
        disabled: !enabled,
        ...(timeout !== undefined && { timeout }),
      },
    }
  }

  if (input.command !== undefined) {
    return { warning: `skipped Claude Code MCP server "${name}"; command is not a string.` }
  }

  if (typeof input.url === "string" && (!type || remoteTypes.has(type))) {
    const headers = isRecord(input) && typeof input.headers === "object" && input.headers !== null
      ? Object.fromEntries(Object.entries(input.headers).filter((e): e is [string, string] => typeof e[1] === "string"))
      : undefined
    return {
      config: {
        type: "remote",
        url: input.url,
        disabled: !enabled,
        ...(headers && { headers }),
        ...(timeout !== undefined && { timeout }),
      },
    }
  }

  if (input.url !== undefined) {
    return { warning: `skipped Claude Code MCP server "${name}"; url is not a string.` }
  }

  if (type && !localTypes.has(type) && !remoteTypes.has(type)) {
    return { warning: `skipped Claude Code MCP server "${name}"; unsupported transport "${type}".` }
  }

  return { warning: `skipped Claude Code MCP server "${name}"; missing command or url.` }
}
