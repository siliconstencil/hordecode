// A second overflow reuses the first checkpoint boundary without starting a
// writer because rebuildEnsuringCheckpoint sees a fitting existing checkpoint.
// Context numbers: usableLimit 61000 (70000 - 8000 output
// - 1000 reserved), pre-overflow lastFinished 42950, post-overflow usage 80832.
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { rebuildEnsuringCheckpoint } from "../../src/session/prompt"

const usableLimit = 61_000
const boundary = "msg_boundary"
// 31072-char user prompt -> ~7.8k estimated tokens before
// the boundary; the boundary message itself and the tail follow it.
const msgs = [
  { info: { id: "msg_prompt", role: "user" }, parts: [{ type: "text", text: "x".repeat(31_072) }] },
  { info: { id: boundary, role: "assistant" }, parts: [{ type: "text", text: "first checkpoint work" }] },
  { info: { id: "msg_tail", role: "assistant" }, parts: [{ type: "text", text: "R1 R4 only" }] },
] as never

function harness(contextTokens: number) {
  const state = { started: 0, rebuilds: 0 }
  const deps = {
    memoryWriteEnabled: true,
    database: {} as never,
    rebuild: () =>
      Effect.sync(() => {
        state.rebuilds += 1
        return true
      }),
    checkpoint: {
      hasCheckpoint: () => Effect.succeed(true),
      lastBoundary: () => Effect.succeed(boundary),
      renderRebuildContext: () => Effect.succeed("# Checkpoint\n\nR1 R4 only.\n"),
      isWriterRunning: () => Effect.succeed(false),
      tryStartCheckpointWriter: () =>
        Effect.sync(() => {
          state.started += 1
          return "started" as const
        }),
      waitForWriter: () => Effect.succeed("success" as const),
    } as never,
  }
  const input = {
    sessionID: "ses_repro" as never,
    msgs,
    agent: "build",
    model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
    writerWaitMs: 1_000,
    contextTokens,
    usableLimit,
    trigger: "overflow" as const,
  }
  return { input, deps, state }
}

describe("missing checkpoint writer reproduction", () => {
  test("second overflow with stale pre-overflow tokens reuses the first checkpoint and starts no writer", async () => {
    const h = harness(42_950)
    const result = await Effect.runPromise(rebuildEnsuringCheckpoint(h.input as never, h.deps as never))
    expect(result).toBe("rebuilt")
    expect(h.state.rebuilds).toBe(1)
    expect(h.state.started).toBe(0)
  })

  test("true post-overflow tokens make the fork freshness guard reject the same boundary", async () => {
    const h = harness(80_832)
    const result = await Effect.runPromise(rebuildEnsuringCheckpoint(h.input as never, h.deps as never))
    expect(result).toBe("rebuild-insufficient")
    expect(h.state.started).toBe(1)
    expect(h.state.rebuilds).toBe(0)
  })
})
