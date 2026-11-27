// A pruned tool part keeps no size in the stored output, so the prune pass
// records the original byte size in the part metadata. Both prune paths (v1
// opencode compaction, v2 core prune) call this helper, so the recorded value
// is measured before the output is rewritten or marked compacted.
import { describe, expect, test } from "bun:test"
import { recordPrunedBytes } from "../../src/session/prune-record"

describe("prune record", () => {
  test("records the original byte size of a pruned tool output", () => {
    const state = { output: "a".repeat(10), metadata: {} as Record<string, unknown> }
    expect(recordPrunedBytes(state)).toBe(10)
    expect(state.metadata.originalBytes).toBe(10)
  })

  test("counts bytes, not characters, for multibyte output", () => {
    const state = { output: "é".repeat(3), metadata: {} as Record<string, unknown> }
    expect(recordPrunedBytes(state)).toBe(6)
    expect(state.metadata.originalBytes).toBe(6)
  })

  test("keeps the metadata the tool already wrote", () => {
    const state = { output: "x", metadata: { truncated: true } as Record<string, unknown> }
    recordPrunedBytes(state)
    expect(state.metadata.truncated).toBe(true)
    expect(state.metadata.originalBytes).toBe(1)
  })
})
