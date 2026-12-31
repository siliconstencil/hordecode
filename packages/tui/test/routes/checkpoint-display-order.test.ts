import { describe, expect, it } from "bun:test"
import path from "node:path"
import { Identifier } from "@opencode-ai/core/id/id"

// G6 (trial-01 F1-4): the rebuild boundary is stored at boundary time + 1 ms so the model context
// keeps the uncovered tail after it. The transcript sorted by time_created, so the
// "checkpoint #N - context rebuilt" marker rendered right after the first user message instead of
// at the rebuild moment. Timestamps below are the trial-01 DB values.
const SESSION_INDEX_PATH = path.join(import.meta.dir, "../../src/routes/session/index.tsx")

describe("checkpoint display order", () => {
  it("places the rebuild boundary at the rebuild moment, keeps others in time order", async () => {
    const { checkpointDisplayOrder } = await import(SESSION_INDEX_PATH)
    const first = 1798241173828
    const rebuiltAt = 1798241476539
    const boundaryID = Identifier.create("msg", "ascending", rebuiltAt)
    const msgs = [
      { id: Identifier.create("msg", "ascending", first), time: { created: first } },
      { id: boundaryID, time: { created: first + 1 } },
      { id: Identifier.create("msg", "ascending", first + 5000), time: { created: first + 5000 } },
      { id: Identifier.create("msg", "ascending", first + 9000), time: { created: first + 9000 } },
      { id: Identifier.create("msg", "ascending", rebuiltAt + 2000), time: { created: rebuiltAt + 2000 } },
    ]
    const parts: Record<string, { id: string; type: string }[]> = { [boundaryID]: [{ id: "prt_1", type: "checkpoint" }] }
    const out = checkpointDisplayOrder(msgs, (id: string) => parts[id] ?? [])
    expect(out.map((m: { id: string }) => m.id)).toEqual([msgs[0], msgs[2], msgs[3], msgs[1], msgs[4]].map((m) => m.id))
    // input (model order) is not mutated
    expect(msgs[1].id).toBe(boundaryID)
  })

  it("returns the same array when no checkpoint part exists", async () => {
    const { checkpointDisplayOrder } = await import(SESSION_INDEX_PATH)
    const msgs = [{ id: Identifier.create("msg", "ascending", 1), time: { created: 1 } }]
    expect(checkpointDisplayOrder(msgs, () => [])).toBe(msgs)
  })
})
