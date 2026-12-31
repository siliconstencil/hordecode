export * as ConfigServerV1 from "./server"

import { Schema } from "effect"
import { PositiveInt } from "../../schema"

export const Server = Schema.Struct({
  port: Schema.optional(PositiveInt).annotate({
    description: "Port to listen on",
  }),
  hostname: Schema.optional(Schema.String).annotate({ description: "Hostname to listen on" }),
  mdns: Schema.optional(Schema.Boolean).annotate({ description: "Enable mDNS service discovery" }),
  mdnsDomain: Schema.optional(Schema.String).annotate({
    description: "Custom domain name for mDNS service (default: hordecode.local)",
  }),
  // Fork delta: Host allowlist extension for request-guard.ts; no upstream counterpart.
  hosts: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description:
      "Extra Host header names the server accepts while bound to a loopback address, for a reverse proxy or tunnel. Exact names, port ignored. Read from the global config only.",
  }),
  cors: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description: "Additional domains to allow for CORS",
  }),
}).annotate({ identifier: "ServerConfig" })
export type Server = Schema.Schema.Type<typeof Server>
