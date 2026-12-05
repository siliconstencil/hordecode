// REV1 I4: the core checkpoint writer path is live in the opencode loop
// (prompt.ts imports SessionCheckpoint from core). A rejected project-memory
// migration there must not defect the writer request or kill the turn.

import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Effect } from "effect"
import { projectMemoryMigratorRef } from "@opencode-ai/core/session/checkpoint"
import {
  lastSpawned,
  promptOps,
  resetCheckpointHarness,
  runWithCheckpoint,
  seedParent,
  settle,
  useCheckpointHarness,
} from "../lib/checkpoint-harness"

describe("checkpoint writer migration failure", () => {
  beforeEach(() => {
    useCheckpointHarness()
  })
  afterEach(() => {
    resetCheckpointHarness()
  })

  it("core writer path survives a rejected migration promise", async () => {
    const previous = projectMemoryMigratorRef.current
    projectMemoryMigratorRef.current = () => Promise.reject(new Error("migration boom"))
    try {
      await runWithCheckpoint((svc) =>
        Effect.gen(function* () {
          const { sessionID } = yield* Effect.sync(() => seedParent())
          const started = yield* svc.tryStartCheckpointWriter({
            sessionID,
            model: { providerID: "test", modelID: "test-model" },
            promptOps: promptOps as never,
          })
          expect(started).toBe("started")
          settle(lastSpawned()!, { status: "success" } as never)
        }),
      )
    } finally {
      projectMemoryMigratorRef.current = previous
    }
  })
})
