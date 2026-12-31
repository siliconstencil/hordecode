export * as ConfigPeerV1 from "./peer"

import { Schema } from "effect"

export const Info = Schema.Struct({
  enabled: Schema.optional(Schema.Boolean).annotate({
    description:
      "Enable the same-machine peer-db/1 channel between Hordecode instances that share one data home (default: false). When false, no peer rows are exchanged and no poller runs.",
  }),
  accept: Schema.optional(Schema.Literals(["off", "same-directory", "allowlist"])).annotate({
    description:
      "Who may deliver a peer message to a session in this instance: 'off' (default), 'same-directory' (the sender's directory must equal this instance's directory), or 'allowlist' (same as same-directory, plus the directories listed in peer.allowlist, whose instances are admitted but whose first message from an unknown sender is held for approval, and the listed peer instance ids, which are admitted directly).",
  }),
  allowlist: Schema.optional(Schema.mutable(Schema.Array(Schema.String))).annotate({
    description:
      "Entries consulted when peer.accept is 'allowlist'. An absolute entry names a directory whose instances are admitted, but the first message from one this instance does not yet know is held for approval. Any other non-empty entry is a peer instance id and is admitted directly.",
  }),
  inbound: Schema.optional(Schema.Literals(["ask", "auto", "deny"])).annotate({
    description:
      "What happens to a message from another session: 'ask' (this user approves it first), 'auto' (delivered and shown in the transcript) or 'deny'. Unset: 'auto' for a sender in the same project directory, 'ask' for any other.",
  }),
}).annotate({ identifier: "PeerConfig" })

export type Info = Schema.Schema.Type<typeof Info>
