export * as ConfigPeerV1 from "./peer"

import { Schema } from "effect"

export const Info = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean).annotate({
    description:
      "Enable the same-machine peer-db/1 channel between Hordecode instances that share one data home (default: false). When false, no peer rows are exchanged and no poller runs.",
  }),
  accept: Schema.optional(Schema.Literals(["off", "same-directory", "allowlist"])).annotate({
    description:
      "Who may deliver a peer message to a session in this instance: 'off' (default), 'same-directory' (the sender's directory must equal this instance's directory), or 'allowlist' (same as same-directory plus the directories listed in peer.allowlist).",
  }),
  allowlist: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description:
      "Absolute directories admitted when peer.accept is 'allowlist'. Relative entries are ignored.",
  }),
}).annotate({ identifier: "PeerConfig" })

export type Info = Schema.Schema.Type<typeof Info>
