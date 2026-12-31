/**
 * K1: crossed checkpoint thresholds survive a new process.
 *
 * Each `horde run --continue` is a new process with a fresh SessionPrune
 * layer. Before the fix the crossed set lived in process memory only, so the
 * first turn of every process re-fired the highest crossed threshold on the
 * same delta. Here every "process" is a fresh layer over the same session
 * meta directory; the checkpoint service is a mock that counts writer starts.
 */
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import * as SessionPrune from "../../src/session/prune"
import * as SessionCheckpoint from "../../src/session/checkpoint"
import * as Session from "../../src/session/session"
import { Config } from "../../src/config/index"
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"

const WINDOW = 200_000
const model = {
  providerID: "mock",
  id: "mock-model",
  limit: { context: WINDOW, output: 0 },
} as any

function processLayer(starts: { n: number }) {
  const deps = Layer.mergeAll(
    Layer.succeed(Config.Service, Config.Service.of({ get: () => Effect.succeed({ checkpoint: { thresholds: ["20%", "40%", "60%", "80%"], reserved: 0 } }) } as any)),
    Layer.succeed(Session.Service, Session.Service.of({ get: () => Effect.succeed({ id: "x" }) } as any)),
    Layer.succeed(
      SessionCheckpoint.Service,
      SessionCheckpoint.Service.of({
        isWriterRunning: () => Effect.succeed(false),
        tryStartCheckpointWriter: () =>
          Effect.sync(() => {
            starts.n++
            return "started" as const
          }),
        waitForWriterSettlement: () => Effect.succeed({ outcome: "success" }),
      } as any),
    ),
    Layer.succeed(
      SupervisorRegistryService.Service,
      SupervisorRegistryService.Service.of({ servesCheckpoint: () => Effect.succeed(true) } as any),
    ),
  )
  return SessionPrune.layer.pipe(Layer.provide(deps))
}

function tokens(total: number) {
  return { total, input: total, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } as any
}

// One continue process: one turn at the given token level.
function runProcess(sessionID: string, level: number, starts: { n: number }) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const prune = yield* SessionPrune.Service
      yield* prune.fireCheckpoints({ sessionID: sessionID as any, model, tokens: tokens(level), promptOps: {} as any })
    }).pipe(Effect.provide(processLayer(starts))),
  )
}

describe("crossed thresholds persist across processes", () => {
  test("a new process does not re-fire a threshold an earlier process fired", async () => {
    const sid = `ses_k1persist_${Date.now()}_a`
    const starts = { n: 0 }
    await runProcess(sid, 45_000, starts) // crosses 40K
    expect(starts.n).toBe(1)
    // ten continue processes, context grows but stays under 80K
    for (let i = 0; i < 10; i++) await runProcess(sid, 46_000 + i * 1_000, starts)
    expect(starts.n).toBe(1)
    // a real new threshold still fires
    await runProcess(sid, 81_000, starts)
    expect(starts.n).toBe(2)
  })

  test("a shrunk context (compaction/rebuild) re-arms the ladder", async () => {
    const sid = `ses_k1persist_${Date.now()}_b`
    const starts = { n: 0 }
    await runProcess(sid, 45_000, starts)
    await runProcess(sid, 41_000, starts) // context fell below the stored level
    expect(starts.n).toBe(2)
  })

  test("resetThresholds clears the persisted set", async () => {
    const sid = `ses_k1persist_${Date.now()}_c`
    const starts = { n: 0 }
    await runProcess(sid, 45_000, starts)
    await Effect.runPromise(
      Effect.gen(function* () {
        const prune = yield* SessionPrune.Service
        yield* prune.resetThresholds(sid as any)
      }).pipe(Effect.provide(processLayer(starts))),
    )
    await runProcess(sid, 46_000, starts)
    expect(starts.n).toBe(2)
  })
})
