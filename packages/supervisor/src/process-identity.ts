// One owner id per process, shared by the supervisor registry (instance_id prefix) and the
// peer heartbeat (peer_instance.id, run-state owner), so registry orphan recovery
// can ask the heartbeat table whether a row's owner still lives. MiMo 0.1.11/0.1.12
// actor/registry.ts:19-22 keep a process-level token too, but settle every other
// instance's rows; Hordecode shares one data home between live processes, so it
// needs owner liveness. HORDECODE_PEER_INSTANCE_ID lets a test model two processes
// in one runtime; production never sets it.
export const id = process.env.HORDECODE_PEER_INSTANCE_ID || `ins_${crypto.randomUUID()}`

// Heartbeat contract: 30 s keeps three probes inside the 90 s stale window.
export const HEARTBEAT_MS = 30_000
export const STALE_MS = 90_000

// A pid that no longer exists proves the owner is gone before its heartbeat goes stale.
// EPERM means the process exists under another user, so it counts as alive.
export function pidAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

export * as ProcessIdentity from "./process-identity"
