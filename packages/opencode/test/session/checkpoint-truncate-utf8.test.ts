delete process.env["OPENCODE_DB"]

import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { eq } from "drizzle-orm"
import { PartTable } from "@opencode-ai/core/session/sql"
import { Database } from "@opencode-ai/core/storage"
import { Token } from "@opencode-ai/core/util/token"
import {
  resetCheckpointHarness,
  runWithCheckpoint,
  seedParent,
  useCheckpointHarness,
} from "../lib/checkpoint-harness"

// MiMo 58f9aa6 (#2922): the per-message cap of the rebuild's recent user input is a byte budget.
describe("checkpoint rebuild truncation of non-ASCII user input", () => {
  beforeEach(() => {
    useCheckpointHarness()
  })
  afterEach(() => {
    resetCheckpointHarness()
  })

  it("keeps head and tail within the per-message cap without splitting characters or overlapping", async () => {
    await runWithCheckpoint((svc) =>
      Effect.gen(function* () {
        const { sessionID, seedMsgID } = yield* Effect.sync(() => seedParent())
        const body = "\u015fu \u00e7al\u0131\u015fma \u011f\u00fc \u6f22\u5b57 \u{1F600} ".repeat(2000)
        Database.use((db) =>
          db
            .update(PartTable)
            .set({ data: { type: "text", text: `BEGIN ${body} END` } as never })
            .where(eq(PartTable.id, `${seedMsgID}-p1` as never))
            .run(),
        )
        const context = yield* svc.renderRebuildContext(sessionID, { agentID: "main", skipWriterWait: true })
        const start = context.indexOf("BEGIN ")
        const entry = context.slice(start, context.indexOf(" END", start) + 4)
        const [head, , tail] = entry.split("\n")
        expect(entry).toContain("elided")
        expect(entry.isWellFormed()).toBe(true)
        // Default per-message cap 2000 tokens: 60% head, 30% tail.
        expect(Token.estimate(head!)).toBeLessThanOrEqual(1200)
        expect(Token.estimate(tail!)).toBeLessThanOrEqual(600)
        expect(Token.estimate(entry)).toBeLessThanOrEqual(2000)
      }),
    )
  })
})
