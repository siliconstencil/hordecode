// The checkpoint writer's child session must record how the writer ran, so the
// fork-mode populations can be separated from stored data later (TK1 found the
// per-call fork mode is not recorded). The record carries: fork mode, the size
// of the delta the writer was given, and the parent message count at trigger
// time.

import { describe, expect, it } from "bun:test"
import { eq } from "drizzle-orm"
import { Effect } from "effect"
import { Database } from "@opencode-ai/core/storage"
import { SessionTable } from "@opencode-ai/core/session/sql"
import {
  useCheckpointHarness,
  resetCheckpointHarness,
  runWithCheckpoint,
  seedParent,
  promptOps,
  afterEach,
  beforeAll,
} from "../lib/checkpoint-harness"

describe("checkpoint writer session metadata", () => {
  beforeAll(() => {
    useCheckpointHarness()
  })
  afterEach(() => {
    resetCheckpointHarness()
  })

  it("records fork mode, delta size and parent message count on the writer session", async () => {
    await runWithCheckpoint((svc) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() => seedParent())
        const started = yield* svc.tryStartCheckpointWriter({
          sessionID,
          model: { providerID: "test", modelID: "test-model" },
          promptOps: promptOps as never,
        })
        expect(started).toBe("started")

        const child = yield* Effect.sync(() =>
          Database.use((d) => d.select().from(SessionTable).where(eq(SessionTable.parent_id, sessionID)).get()),
        )
        expect(child).toBeDefined()
        expect(child!.metadata).toMatchObject({
          checkpointForkMode: false,
          checkpointDeltaMessages: 1,
          checkpointParentMessages: 1,
        })
      }),
    )
  })
})
