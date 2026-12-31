import { describe, expect, test, beforeEach, afterEach } from "bun:test"
import { Effect, Layer, Logger } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { sessionPromptRef } from "@opencode-ai/inbox/inbox-ref"
import { Notice } from "@opencode-ai/core/notice"
import { Config } from "../../src/config/config"
import { PeerMessage } from "../../src/peer/message"
import { PeerPoller } from "../../src/peer/poller"

function kit(input: { enabled?: boolean; notices?: boolean } = {}) {
  let version = 1
  let pragmaFails = false
  let readsFail = false
  let signature = "0:"
  let noticesEnabled = input.notices ?? true
  const drains: string[] = []
  const noticeCalls: Array<{ kind: "note" | "recovered"; key: string; enabled: boolean; message: string }> = []
  const db = {
    get: (query: { queryChunks?: { value?: unknown[] }[] }) => {
      const text = (query.queryChunks?.[0]?.value as string[] | undefined)?.join("") ?? ""
      if (readsFail) return Effect.die(new Error("SQLITE_BUSY: database is locked"))
      if (text.includes("data_version")) {
        if (pragmaFails) return Effect.die(new Error("no pragma"))
        return Effect.succeed({ data_version: version })
      }
      return Effect.succeed({ n: 1, last: signature })
    },
  }
  const messages = {
    pending: () => Effect.succeed(["ses_a"]),
    drain: (args: { sessionId: string }) =>
      Effect.sync(() => {
        drains.push(args.sessionId)
        return { claimed: 1, delivered: 1, deferred: false }
      }),
  }
  let enabled = input.enabled ?? true
  const config = {
    get: () => Effect.sync(() => ({ peer: { enabled }, notices: noticesEnabled })),
  }
  const notice = {
    note: (key: string, options: { enabled: boolean; message: string }) =>
      Effect.sync(() => {
        noticeCalls.push({ kind: "note", key, enabled: options.enabled, message: options.message })
      }),
    recovered: (key: string, options: { enabled: boolean; message: string }) =>
      Effect.sync(() => {
        noticeCalls.push({ kind: "recovered", key, enabled: options.enabled, message: options.message })
      }),
  }
  const layer = PeerPoller.layer.pipe(
    Layer.provide(Layer.succeed(Database.Service, { db } as never)),
    Layer.provide(Layer.succeed(Config.Service, config as never)),
    Layer.provide(Layer.succeed(PeerMessage.Service, messages as never)),
    Layer.provide(Layer.succeed(Notice.Service, notice as never)),
  )
  return {
    layer,
    drains,
    noticeCalls,
    setNotices: (value: boolean) => (noticesEnabled = value),
    setVersion: (value: number) => (version = value),
    breakPragma: () => (pragmaFails = true),
    failReads: (value: boolean) => (readsFail = value),
    setSignature: (value: string) => (signature = value),
    setEnabled: (value: boolean) => (enabled = value),
  }
}

function withKit<A>(k: ReturnType<typeof kit>, body: (poller: PeerPoller.Interface) => Effect.Effect<A>) {
  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* body(yield* PeerPoller.Service)
    }).pipe(Effect.provide(k.layer)),
  )
}

describe("peer poller", () => {
  let wakeups = 0
  const previous = sessionPromptRef.current

  beforeEach(() => {
    wakeups = 0
    PeerPoller.resetStartedForTest()
    sessionPromptRef.current = {
      loop: () =>
        Effect.sync(() => {
          wakeups += 1
          return { info: {}, parts: [] } as never
        }),
      prompt: () => Effect.succeed(undefined),
    }
  })

  afterEach(() => {
    sessionPromptRef.current = previous
    PeerPoller.resetStartedForTest()
  })

  test("the first probe drains and wakes, an unchanged version does not", async () => {
    const k = kit()
    const result = await withKit(k, (poller) =>
      Effect.gen(function* () {
        const first = yield* poller.probe()
        const second = yield* poller.probe()
        yield* Effect.sleep(20)
        return { first, second, stats: yield* poller.stats() }
      }),
    )

    expect(result.first.changed).toBe(true)
    expect(result.first.delivered).toBe(1)
    expect(result.second.changed).toBe(false)
    expect(k.drains).toEqual(["ses_a"])
    expect(wakeups).toBe(1)
    expect(result.stats.probes).toBe(2)
    expect(result.stats.drains).toBe(1)
    expect(result.stats.wakeups).toBe(1)
  })

  test("a version bump drains again", async () => {
    const k = kit()
    await withKit(k, (poller) =>
      Effect.gen(function* () {
        yield* poller.probe()
        k.setVersion(2)
        const bumped = yield* poller.probe()
        yield* Effect.sleep(20)
        expect(bumped.changed).toBe(true)
      }),
    )

    expect(k.drains).toEqual(["ses_a", "ses_a"])
    expect(wakeups).toBe(2)
  })

  test("falls back to the table signature when the pragma fails", async () => {
    const k = kit()
    k.breakPragma()
    const result = await withKit(k, (poller) =>
      Effect.gen(function* () {
        const first = yield* poller.probe()
        const second = yield* poller.probe()
        k.setSignature("2:01B")
        const third = yield* poller.probe()
        return { first, second, third }
      }),
    )

    expect(result.first.fallback).toBe(true)
    expect(result.first.changed).toBe(true)
    expect(result.second.changed).toBe(false)
    expect(result.third.changed).toBe(true)
  })

  test("probe failure notes peer:poll and the next success recovers", async () => {
    const k = kit()
    await withKit(k, (poller) =>
      Effect.gen(function* () {
        k.breakPragma()
        k.failReads(true)
        yield* Effect.exit(poller.probe())
        k.failReads(false)
        yield* poller.probe()
      }),
    )
    expect(k.noticeCalls).toEqual([
      expect.objectContaining({ kind: "note", key: "peer:poll", enabled: true }),
      expect.objectContaining({ kind: "recovered", key: "peer:poll", enabled: true }),
    ])
  })

  test("notices false passes enabled=false to the notice helper", async () => {
    const k = kit({ notices: false })
    await withKit(k, (poller) =>
      Effect.gen(function* () {
        k.breakPragma()
        k.failReads(true)
        yield* Effect.exit(poller.probe())
      }),
    )
    expect(k.noticeCalls).toEqual([
      expect.objectContaining({ kind: "note", key: "peer:poll", enabled: false }),
    ])
  })

  test("start is process-wide", async () => {
    const k = kit()
    const result = await withKit(k, (poller) =>
      Effect.gen(function* () {
        yield* poller.init()
        yield* poller.init()
        return yield* poller.running()
      }),
    )
    expect(result).toBe(true)
  })

  test("disabled config parks the poller without probing", async () => {
    const k = kit({ enabled: false })
    const result = await withKit(k, (poller) =>
      Effect.gen(function* () {
        yield* poller.init()
        yield* poller.init()
        yield* Effect.sleep(200)
        return { running: yield* poller.running(), stats: yield* poller.stats() }
      }),
    )
    expect(result.running).toBe(true)
    expect(result.stats.probes).toBe(0)
  })

  test("picks up peer.enabled change at runtime", async () => {
    const k = kit({ enabled: false })
    PeerPoller.setDisabledCheckMsForTest(20)
    const result = await withKit(k, (poller) =>
      Effect.gen(function* () {
        yield* poller.init()
        yield* Effect.sleep(50)
        const disabled = yield* poller.stats()
        k.setEnabled(true)
        yield* Effect.sleep(180)
        const enabled = yield* poller.stats()
        return { disabled, enabled }
      }),
    )
    expect(result.disabled.probes).toBe(0)
    expect(result.enabled.probes).toBeGreaterThan(0)
  })

  test("a locked DB throttles poll warnings and backs off", async () => {
    const k = kit({ enabled: true })
    k.failReads(true)
    const messages: string[] = []
    const logger = Logger.layer([
      Logger.make<unknown, void>((options) => {
        if (Array.isArray(options.message)) messages.push(String(options.message[0]))
      }),
    ])
    const stats = await Effect.runPromise(
      Effect.gen(function* () {
        const poller = yield* PeerPoller.Service
        yield* poller.init()
        yield* Effect.sleep(350)
        return yield* poller.stats()
      }).pipe(
        Effect.provide(k.layer),
        Effect.provide(logger),
      ),
    )
    // One probe at 100 ms, then a 1 s backoff: no second probe in 350 ms.
    expect(stats.probes).toBe(1)
    expect(messages.filter((m) => m === "peer poll failed")).toHaveLength(1)
  })

  test("measures the pragma probe cost", async () => {
    const k = kit({ enabled: false })
    const probes = 200
    const before = process.cpuUsage()
    const result = await withKit(k, (poller) =>
      Effect.gen(function* () {
        yield* poller.probe()
        for (let i = 1; i < probes; i++) yield* poller.probe()
        return yield* poller.stats()
      }),
    )
    const delta = process.cpuUsage(before)
    const cpuMs = (delta.user + delta.system) / 1000
    expect(result.probes).toBe(probes)
    expect(result.fallback).toBe(false)
    console.log(`peer poller pragma: ${probes} probes, cpu_ms=${cpuMs.toFixed(2)}, per_probe_us=${((cpuMs * 1000) / probes).toFixed(1)}`)
  })

  test("measures the idle probe cost", async () => {    const k = kit({ enabled: false })
    k.breakPragma()
    const probes = 200
    const before = process.cpuUsage()
    const result = await withKit(k, (poller) =>
      Effect.gen(function* () {
        // Warm the first-change path, then measure steady-state probes.
        yield* poller.probe()
        for (let i = 1; i < probes; i++) yield* poller.probe()
        return yield* poller.stats()
      }),
    )
    const delta = process.cpuUsage(before)
    const cpuMs = (delta.user + delta.system) / 1000
    expect(result.probes).toBe(probes)
    expect(result.delivered).toBe(1)
    expect(cpuMs).toBeLessThan(250)
    console.log(`peer poller: ${probes} probes, cpu_ms=${cpuMs.toFixed(2)}, per_probe_us=${((cpuMs * 1000) / probes).toFixed(1)}`)
  })
})
