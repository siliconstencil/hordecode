delete process.env["OPENCODE_DB"]

import { it } from "bun:test"
import { Effect } from "effect"
import {
  useCheckpointHarness,
  resetCheckpointHarness,
  runWithCheckpoint,
  seedParent,
  promptOps,
  lastSpawned,
  afterEach,
  beforeAll,
  describe,
  expect,
} from "../lib/checkpoint-harness"
import { beginMainRequest, endMainRequest } from "@opencode-ai/core/session/request-activity"
import { spendCapRef } from "@opencode-ai/core/session/spend-cap-state"

describe("checkpoint writer main-stream guard", () => {
  beforeAll(() => {
    useCheckpointHarness()
  })
  afterEach(() => {
    resetCheckpointHarness()
  })

  it("never starts a writer while the parent main request is open", async () => {
    await runWithCheckpoint((svc) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() => seedParent())
        beginMainRequest(sessionID)
        try {
          const blocked = yield* svc.tryStartCheckpointWriter({
            sessionID,
            model: { providerID: "test", modelID: "test-model" },
            promptOps: promptOps as never,
            trigger: "threshold",
          })
          expect(blocked).toBe("skipped")
          expect(lastSpawned()).toBeUndefined()
        } finally {
          endMainRequest(sessionID)
        }

        const allowed = yield* svc.tryStartCheckpointWriter({
          sessionID,
          model: { providerID: "test", modelID: "test-model" },
          promptOps: promptOps as never,
          trigger: "threshold",
        })
        expect(allowed).toBe("started")
      }),
    )
  })

  it("never creates a writer session while the tree is over its spend cap", async () => {
    await runWithCheckpoint((svc) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() => seedParent())
        // The gate asks the cap check live; no prompt-loop run set any state before this call.
        const asked: string[] = []
        const previous = spendCapRef.current
        spendCapRef.current = (id) => Effect.sync(() => (asked.push(id), true))
        try {
          const blocked = yield* svc.tryStartCheckpointWriter({
            sessionID,
            model: { providerID: "test", modelID: "test-model" },
            promptOps: promptOps as never,
            trigger: "idle",
          })
          expect(blocked).toBe("skipped")
          expect(lastSpawned()).toBeUndefined()
          expect(asked).toEqual([sessionID])
        } finally {
          spendCapRef.current = previous
        }
        const allowed = yield* svc.tryStartCheckpointWriter({
          sessionID,
          model: { providerID: "test", modelID: "test-model" },
          promptOps: promptOps as never,
          trigger: "idle",
        })
        expect(allowed).toBe("started")
      }),
    )
  })
})
