// A pruned tool part keeps no size in the stored output: the v1 pass marks the
// part compacted and the model-side replacement drops the text, the v2 pass
// rewrites the output to head+tail. The prune pass therefore records the
// original byte size in the part metadata before it touches the output.
// Both prune paths (packages/opencode/src/session/compaction.ts and
// packages/core/src/session/prune.ts) call this helper, so the recorded value
// is measured once and in one place.

export const PRUNE_ORIGINAL_BYTES_KEY = "originalBytes"

/**
 * Records the byte size of a completed tool state before pruning and returns
 * it. The byte count is the UTF-8 length, not the character count.
 */
export function recordPrunedBytes(state: { output: string; metadata?: Record<string, unknown> }) {
  const bytes = Buffer.byteLength(state.output, "utf8")
  state.metadata = { ...(state.metadata ?? {}), [PRUNE_ORIGINAL_BYTES_KEY]: bytes }
  return bytes
}
