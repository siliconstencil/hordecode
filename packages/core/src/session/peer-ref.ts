import type { Effect } from "effect"

// XH slice 2: the core loop must drain peer rows without importing the
// opencode peer service (core cannot depend on the product package). The
// product sets this ref when its PeerMessage layer is built, exactly like
// inbox-ref does for the supervisor queue. Undefined means no peer channel in
// this process.
export interface PeerDrainRef {
  readonly drain: (sessionID: string, agentID: string) => Effect.Effect<number>
}

export const peerDrainRef: { current?: PeerDrainRef } = {}

export * as PeerRef from "./peer-ref"
