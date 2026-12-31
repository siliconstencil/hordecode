import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Notice } from "@opencode-ai/core/notice"
import { UpkeepScheduler } from "@/database/upkeep"

const env = {
  nodeEnv: process.env.NODE_ENV,
  horde: process.env.HORDECODE_DB_UPKEEP,
  opencode: process.env.OPENCODE_DB_UPKEEP,
}

afterEach(() => {
  process.env.NODE_ENV = env.nodeEnv
  if (env.horde === undefined) delete process.env.HORDECODE_DB_UPKEEP
  else process.env.HORDECODE_DB_UPKEEP = env.horde
  if (env.opencode === undefined) delete process.env.OPENCODE_DB_UPKEEP
  else process.env.OPENCODE_DB_UPKEEP = env.opencode
  UpkeepScheduler.resetStartedForTest()
})

function fakeNotice() {
  const calls: Array<{ kind: "note" | "recovered"; key: string; enabled: boolean }> = []
  const service = Notice.Service.of({
    note: (key, options) =>
      Effect.sync(() => {
        calls.push({ kind: "note", key, enabled: options.enabled })
      }),
    recovered: (key, options) =>
      Effect.sync(() => {
        calls.push({ kind: "recovered", key, enabled: options.enabled })
      }),
  })
  return { calls, layer: Layer.succeed(Notice.Service, service) }
}

describe("UpkeepScheduler notices", () => {
  test("holds every cycle for two minutes after process start", () => {
    const start = 1_000_000
    expect(UpkeepScheduler.inStartupGrace(start, start + 119_999)).toBe(true)
    expect(UpkeepScheduler.inStartupGrace(start, start + 120_000)).toBe(false)
  })

  test("a failed start notes db.upkeep once", async () => {
    process.env.NODE_ENV = "production"
    delete process.env.HORDECODE_DB_UPKEEP
    delete process.env.OPENCODE_DB_UPKEEP
    const fake = fakeNotice()
    const config = { get: () => Effect.fail(new Error("config broken")) }
    await Effect.runPromise(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* UpkeepScheduler.start(config as never, { db: {} } as never, notice)
      }).pipe(Effect.provide(fake.layer)),
    )
    expect(fake.calls).toEqual([expect.objectContaining({ kind: "note", key: "db.upkeep", enabled: true })])
  })

  test("a cycle failure notes db.upkeep and leaves the loop alive", async () => {
    process.env.NODE_ENV = "production"
    delete process.env.HORDECODE_DB_UPKEEP
    delete process.env.OPENCODE_DB_UPKEEP
    const fake = fakeNotice()
    const config = { get: () => Effect.succeed({ notices: true, db: { upkeep: true, idle_minutes: 0 } }) }
    await Effect.runPromise(
      Effect.gen(function* () {
        const notice = yield* Notice.Service
        yield* UpkeepScheduler.start(config as never, { db: {} } as never, notice, { startedAt: 0 })
        yield* Effect.sleep(100)
      }).pipe(Effect.provide(fake.layer)),
    )
    expect(fake.calls).toContainEqual(expect.objectContaining({ kind: "note", key: "db.upkeep", enabled: true }))
  })
})
