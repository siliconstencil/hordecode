import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "../../src/config/config"
import { PeerInstance } from "../../src/peer/instance"

function kit() {
  const inserts: Array<Record<string, unknown>> = []
  const db = {
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: () => ({
          run: () => {
            inserts.push(values)
            return Effect.succeed(undefined)
          },
        }),
      }),
    }),
    update: () => ({
      set: () => ({
        where: () => ({
          run: () => Effect.succeed(undefined),
        }),
      }),
    }),
  }
  const config = {
    get: () => Effect.succeed({ peer: { enabled: false } }),
  }
  const layer = PeerInstance.layer.pipe(
    Layer.provide(Layer.succeed(Database.Service, { db } as never)),
    Layer.provide(Layer.succeed(Config.Service, config as never)),
  )
  return { layer, inserts }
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

  test("three init calls fork one heartbeat loop and register once", async () => {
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
  })
})
