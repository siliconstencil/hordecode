delete process.env["OPENCODE_DB"]

import { describe, it, expect, beforeAll, afterEach } from "bun:test"
import { Effect } from "effect"
import { rebuildEnsuringCheckpoint } from "@/session/prompt"
import {
  useCheckpointHarness,
  resetCheckpointHarness,
  runWithCheckpoint,
  seedParent,
  promptOps,
  lastSpawned,
  pollWithTimeout,
  readWriterTrigger,
} from "../lib/checkpoint-harness"

describe("checkpoint trigger reason", () => {
  beforeAll(() => {
    useCheckpointHarness()
  })
  afterEach(() => {
    resetCheckpointHarness()
  })

  it("persists the threshold trigger on the writer session metadata", async () => {
    await runWithCheckpoint((svc) =>
      Effect.gen(function* () {
        const { sessionID } = yield* Effect.sync(() => seedParent())
        yield* svc
          .tryStartCheckpointWriter({
            sessionID,
            model: { providerID: "test", modelID: "test-model" },
            promptOps,
            level: 1000,
            trigger: "threshold",
          } as never)
          .pipe(Effect.catch(() => Effect.succeed("skipped")))
        yield* pollWithTimeout(
          Effect.sync(() => (lastSpawned() ? (true as const) : undefined)),
          "threshold checkpoint writer never spawned",
        )
        expect(readWriterTrigger(sessionID)).toBe("threshold")
      }),
    )
  })

  it("labels an untagged rebuild writer as overflow", async () => {
    let captured: { trigger?: string } | undefined
    const checkpoint = {
      isWriterRunning: () => Effect.succeed(false),
      tryStartCheckpointWriter: (input: { trigger?: string }) =>
        Effect.sync(() => {
          captured = input
          return "started"
        }),
      waitForWriter: () => Effect.succeed("success"),
      lastBoundary: () => Effect.succeed(undefined),
      hasCheckpoint: () => Effect.succeed(false),
      renderRebuildContext: () => Effect.succeed(""),
    }
    await Effect.runPromise(
      rebuildEnsuringCheckpoint(
        {
          sessionID: "ses_test" as never,
          msgs: [],
          agent: "build",
          model: { providerID: "test", id: "test-model" },
          writerWaitMs: 1000,
          contextTokens: 1000,
          usableLimit: 100000,
        },
        { memoryWriteEnabled: true, checkpoint: checkpoint as never, database: {} as never, rebuild: () => Effect.succeed(false) },
      ),
    )
    expect(captured?.trigger).toBe("overflow")
  })

  it("labels a manual rebuild writer as rebuild", async () => {
    let captured: { trigger?: string } | undefined
    const checkpoint = {
      isWriterRunning: () => Effect.succeed(false),
      tryStartCheckpointWriter: (input: { trigger?: string }) =>
        Effect.sync(() => {
          captured = input
          return "started"
        }),
      waitForWriter: () => Effect.succeed("success"),
      lastBoundary: () => Effect.succeed(undefined),
      hasCheckpoint: () => Effect.succeed(false),
      renderRebuildContext: () => Effect.succeed(""),
    }
    await Effect.runPromise(
      rebuildEnsuringCheckpoint(
        {
          sessionID: "ses_test" as never,
          msgs: [],
          agent: "build",
          model: { providerID: "test", id: "test-model" },
          writerWaitMs: 1000,
          contextTokens: 1000,
          usableLimit: 100000,
          trigger: "rebuild",
        } as never,
        { memoryWriteEnabled: true, checkpoint: checkpoint as never, database: {} as never, rebuild: () => Effect.succeed(false) },
      ),
    )
    expect(captured?.trigger).toBe("rebuild")
  })
})
