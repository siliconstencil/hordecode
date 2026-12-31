// FORK_DELTA: upstream opencode 1.19.6 packages/opencode/src/mcp/index.ts marks a dropped server failed for the rest of
// the session. opencode 2.5.0 packages/core/src/mcp/{resilience,lifecycle}.ts keeps its tools and reconnects; this is
// the same idea for the 1.x service. Attempts are bounded: a server that keeps dying must not be started forever.

/** Wait before each background attempt. */
export const DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000]

/** A connection that lived this long counts as healthy, so its next drop starts with fresh attempts. */
export const STABLE_MS = 60_000

export function attemptsAfterDrop(used: number, livedMs: number) {
  return livedMs >= STABLE_MS ? 0 : used
}

export * as McpReconnect from "./reconnect"
