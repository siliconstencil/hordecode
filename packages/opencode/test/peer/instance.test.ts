import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect, Layer, Logger } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "../../src/config/config"
import { PeerInstance } from "../../src/peer/instance"

function kit(input: { enabled?: boolean; failInsert?: boolean; failUpdate?: boolean } = {}) {
  const inserts: Array<Record<string, unknown>> = []
  let insertAttempts = 0
  let updateAttempts = 0
  let failInsert = input.failInsert ?? false
  let failUpdate = input.failUpdate ?? false
  const db = {
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: () => ({
          run: () => {
            insertAttempts += 1
            if (failInsert) return Effect.die(new Error("SQLITE_BUSY: database is locked"))
            inserts.push(values)
            return Effect.succeed(undefined)
          },
        }),
      }),
    }),
    delete: () => ({ where: () => ({ run: () => Effect.succeed(undefined) }) }),
    update: () => ({
      set: () => ({
        where: () => ({
          run: () => {
            updateAttempts += 1
            if (failUpdate) return Effect.die(new Error("SQLITE_BUSY: database is locked"))
            return Effect.succeed(undefined)
          },
        }),
      }),
    }),
  }
  const config = {
    get: () => Effect.succeed({ peer: { enabled: input.enabled ?? false } }),
  }
  const layer = PeerInstance.layer.pipe(
    Layer.provide(Layer.succeed(Database.Service, { db } as never)),
    Layer.provide(Layer.succeed(Config.Service, config as never)),
  )
  return {
    layer,
    inserts,
    updates: () => updateAttempts,
    insertAttempts: () => insertAttempts,
    failInsert: (value: boolean) => (failInsert = value),
    failUpdate: (value: boolean) => (failUpdate = value),
  }
}

function run<A>(layer: ReturnType<typeof kit>["layer"], body: (peer: PeerInstance.Interface) => Effect.Effect<A>) {
  return Effect.runPromise(
    Effect.gen(function* () {
      return yield* body(yield* PeerInstance.Service)
    }).pipe(Effect.provide(layer)),
  )
}

describe("peer instance init", () => {
  beforeEach(() => PeerInstance.resetStartedForTest())
  afterEach(() => PeerInstance.resetStartedForTest())

  test("disabled peer still heartbeats for run-state liveness", async () => {
    const k = kit()
    await run(k.layer, (peer) =>
      Effect.gen(function* () {
        yield* peer.init()
        yield* peer.init()
        yield* peer.init()
      }),
    )

    expect(PeerInstance.heartbeatLoopsForTest()).toBe(1)
    expect(k.inserts).toHaveLength(1)
    expect(k.inserts[0]?.state).toBe("active")
    expect(k.updates()).toBeGreaterThan(0)
  })

  test("enabled peer three init calls fork one heartbeat loop and register once", async () => {
    const k = kit({ enabled: true })
    await run(k.layer, (peer) =>
      Effect.gen(function* () {
        yield* peer.init()
        yield* peer.init()
        yield* peer.init()
      }),
    )

    expect(PeerInstance.heartbeatLoopsForTest()).toBe(1)
    expect(k.inserts).toHaveLength(1)
    expect(k.inserts[0]?.state).toBe("active")
  })

  test("a DB error on the first heartbeat does not mark init started until a write succeeds", async () => {
    const k = kit({ failInsert: true })
    await run(k.layer, (peer) =>
      Effect.gen(function* () {
        yield* peer.init()
        // Still unstarted: a later init retries the first heartbeat.
        yield* peer.init()
      }),
    )
    expect(k.inserts).toHaveLength(0)
    expect(k.insertAttempts()).toBe(2)
    expect(PeerInstance.heartbeatLoopsForTest()).toBe(1)

    k.failInsert(false)
    await run(k.layer, (peer) =>
      Effect.gen(function* () {
        yield* peer.init()
        // Now started: another init does not touch the database.
        yield* peer.init()
      }),
    )
    expect(k.inserts).toHaveLength(1)
    expect(k.insertAttempts()).toBe(3)
    expect(PeerInstance.heartbeatLoopsForTest()).toBe(1)
  })

  test("heartbeat logs once per failure streak and keeps going", async () => {
    const k = kit({ failInsert: true })
    const messages: string[] = []
    const logger = Logger.layer([
      Logger.make<unknown, void>((options) => {
        if (Array.isArray(options.message)) messages.push(String(options.message[0]))
      }),
    ])
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const peer = yield* PeerInstance.Service
          yield* peer.heartbeat()
          yield* peer.heartbeat()
          yield* peer.heartbeat()
          k.failInsert(false)
          yield* peer.heartbeat()
          k.failInsert(true)
          yield* peer.heartbeat()
        }).pipe(Effect.provide(k.layer))
      }).pipe(Effect.provide(logger)),
    )

    expect(k.insertAttempts()).toBe(5)
    expect(messages.filter((m) => m === "peer heartbeat failed; retrying on the next tick")).toHaveLength(2)
    expect(messages.filter((m) => m === "peer heartbeat recovered")).toHaveLength(1)
  })
})

describe("peer instance pruning", () => {
  test("sweep deletes instance rows idle past retention and keeps recent and own rows", async () => {
    const { PeerInstanceTable } = await import("../../src/peer/sql")
    const { PeerIdentity } = await import("../../src/peer/identity")
    const layer = PeerInstance.layer.pipe(
      Layer.provideMerge(Database.layerFromPath(":memory:")),
      Layer.provide(Layer.succeed(Config.Service, { get: () => Effect.succeed({ peer: { enabled: true } }) } as never)),
    )
    const now = Date.now()
    const row = (id: string, state: "active" | "stale" | "stopped", heartbeat: number) => ({
      id,
      pid: 1,
      directory: "/work",
      protocol: "peer-db/1",
      version: "test",
      started_at: heartbeat,
      heartbeat_at: heartbeat,
      state,
    })
    const ids = await Effect.runPromise(
      Effect.gen(function* () {
        const peer = yield* PeerInstance.Service
        const { db } = yield* Database.Service
        yield* db
          .insert(PeerInstanceTable)
          .values([
            row("old-stopped", "stopped", now - 2 * 3_600_000),
            row("old-stale", "stale", now - 2 * 3_600_000),
            row("old-active", "active", now - 2 * 3_600_000),
            row("recent-stale", "stale", now - 120_000),
            row(PeerIdentity.id, "active", now - 2 * 3_600_000),
          ])
          .run()
          .pipe(Effect.orDie)
        yield* peer.sweep()
        const rows = yield* db.select({ id: PeerInstanceTable.id }).from(PeerInstanceTable).all().pipe(Effect.orDie)
        return rows.map((r: { id: string }) => r.id).sort()
      }).pipe(Effect.provide(layer)),
    )
    expect(ids).toEqual(["recent-stale", PeerIdentity.id].sort())
  })
})
