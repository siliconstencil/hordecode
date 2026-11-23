import { InstallationVersion } from "@opencode-ai/core/installation/version"

// Advisory process identity (OD5: no signatures). One value per process, so
// every layer in this instance agrees on the owner of a run-state row and the
// sender of a peer message. HORDECODE_PEER_INSTANCE_ID exists so a test can
// model two processes in one runtime; production never sets it.
export const id = process.env.HORDECODE_PEER_INSTANCE_ID || `ins_${crypto.randomUUID()}`
export const pid = process.pid
export const startedAt = Date.now()
export const version = InstallationVersion

// Heartbeat contract: 30 s keeps three probes inside the 90 s stale window.
export const HEARTBEAT_MS = 30_000
export const STALE_MS = 90_000

// The product-wide channel name a heartbeat advertises. A sender writes only
// to instances whose heartbeat carries this protocol (OD6).
export const PROTOCOL = "peer-db/1"

// No protocol advertised: the instance is visible for run-state ownership but
// is not a peer-channel target.
export const PROTOCOL_NONE = "none"

export * as PeerIdentity from "./identity"
