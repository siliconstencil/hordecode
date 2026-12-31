export * as ConfigMCPV1 from "./mcp"

import { Schema } from "effect"
import { PositiveInt } from "../../schema"

// Upstream opencode 1.19.6 packages/core/src/v1/config/mcp.ts:20 accepts only a bare number;
// Hordecode adopts the per-server timeout object from opencode 2.2.5 packages/schema/src/mcp.ts:7-17 with idle.
export const Timeout = Schema.Union([
  PositiveInt,
  Schema.Struct({
    startup: Schema.optional(PositiveInt).annotate({
      description: "Maximum time in milliseconds to establish and initialize the MCP server.",
    }),
    catalog: Schema.optional(PositiveInt).annotate({
      description: "Maximum time in milliseconds to wait for MCP discovery requests such as tools/list and prompts/list.",
    }),
    idle: Schema.optional(PositiveInt).annotate({
      description: "Maximum idle time in milliseconds between progress notifications for an MCP tool call.",
    }),
    execution: Schema.optional(PositiveInt).annotate({
      description: "Maximum total time in milliseconds to wait for MCP tool and prompt execution.",
    }),
  }),
]).annotate({
  identifier: "McpTimeoutConfig",
  description: "Timeout in ms, or an object with startup, catalog, idle, and execution limits.",
})
export type Timeout = Schema.Schema.Type<typeof Timeout>

export const Local = Schema.Struct({
  type: Schema.Literal("local").annotate({ description: "Type of MCP server connection" }),
  command: Schema.mutable(Schema.Array(Schema.String)).annotate({
    description: "Command and arguments to run the MCP server",
  }),
  cwd: Schema.optional(Schema.String).annotate({
    description: "Working directory for the MCP server process. Relative paths resolve from the workspace directory.",
  }),
  environment: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
    description: "Environment variables to set when running the MCP server",
  }),
  enabled: Schema.optional(Schema.Boolean).annotate({
    description: "Enable or disable the MCP server on startup",
  }),
  // Accepts the object timeout shape; a bare number keeps the idle meaning.
  timeout: Schema.optional(Timeout).annotate({
    description:
      "Timeout in ms for MCP server requests, or an object with startup, catalog, idle, and execution limits. A bare number sets idle. Defaults are 30000, 30000, 60000, and 3600000 ms.",
  }),
}).annotate({ identifier: "McpLocalConfig" })
export type Local = Schema.Schema.Type<typeof Local>

export const OAuth = Schema.Struct({
  clientId: Schema.optional(Schema.String).annotate({
    description: "OAuth client ID. If not provided, dynamic client registration (RFC 7591) will be attempted.",
  }),
  clientSecret: Schema.optional(Schema.String).annotate({
    description: "OAuth client secret (if required by the authorization server)",
  }),
  scope: Schema.optional(Schema.String).annotate({ description: "OAuth scopes to request during authorization" }),
  callbackPort: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }))).annotate({
    description:
      "Port for the local OAuth callback server (default: 19876). Shorthand for redirectUri when only the port needs changing. Ignored if redirectUri is set.",
  }),
  redirectUri: Schema.optional(Schema.String).annotate({
    description: "OAuth redirect URI (default: http://127.0.0.1:19876/mcp/oauth/callback).",
  }),
}).annotate({ identifier: "McpOAuthConfig" })
export type OAuth = Schema.Schema.Type<typeof OAuth>

export const Remote = Schema.Struct({
  type: Schema.Literal("remote").annotate({ description: "Type of MCP server connection" }),
  url: Schema.String.annotate({ description: "URL of the remote MCP server" }),
  enabled: Schema.optional(Schema.Boolean).annotate({
    description: "Enable or disable the MCP server on startup",
  }),
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)).annotate({
    description: "Headers to send with the request",
  }),
  oauth: Schema.optional(Schema.Union([OAuth, Schema.Literal(false)])).annotate({
    description: "OAuth authentication configuration for the MCP server. Set to false to disable OAuth auto-detection.",
  }),
  // Accepts the object timeout shape; a bare number keeps the idle meaning.
  timeout: Schema.optional(Timeout).annotate({
    description:
      "Timeout in ms for MCP server requests, or an object with startup, catalog, idle, and execution limits. A bare number sets idle. Defaults are 30000, 30000, 60000, and 3600000 ms.",
  }),
}).annotate({ identifier: "McpRemoteConfig" })
export type Remote = Schema.Schema.Type<typeof Remote>

export const Info = Schema.Union([Local, Remote]).annotate({ discriminator: "type" })
export type Info = Schema.Schema.Type<typeof Info>
