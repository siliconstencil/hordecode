import { beforeEach, describe, expect } from "bun:test"
import { Context, Effect, Layer } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Database } from "@opencode-ai/core/database/database"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Session } from "@/session/session"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Scheduler } from "@opencode-ai/cron"
import { layer as schedLayer } from "@opencode-ai/cron/scheduler"
import { TestInstance } from "../fixture/fixture"
import { resetDatabase } from "../fixture/db"
import { testEffect } from "../lib/effect"

// Spy layer: delegates to the REAL Scheduler (so cron logic actually runs) while recording
// every sessionID that gets armed via start(). This makes the session-side arming call site
// (session.ts:684-686, 695-697) observable without mocking cron behavior.
const armedSessionIDs: string[] = []
const startCalls: Array<{ sessionID: string; dir?: string; canFire?: () => boolean }> = []
const realScheduler: any = await Effect.runPromise(
  Effect.scoped(Layer.build(schedLayer)).pipe(Effect.map((ctx: any) => Context.get(ctx, Scheduler.Scheduler as any))),
)
const spySchedulerLayer = Layer.succeed(
  Scheduler.Scheduler as any,
  Scheduler.Scheduler.of({
    ...realScheduler,
    start: (opts: any) => {
      armedSessionIDs.push(opts.sessionID)
      startCalls.push({ sessionID: opts.sessionID, dir: opts.dir, canFire: opts.canFire })
      return realScheduler.start(opts)
    },
  } as any),
)

const env = AppNodeBuilder.build(
  LayerNode.group([Session.node, SessionProjector.node, EventV2Bridge.node, Database.node]),
  [[Scheduler.node as any, spySchedulerLayer]],
)
const it = testEffect(env)

// TSI: this file no longer imports ./preload. That module set a process-global
// per-file OPENCODE_DB/HORDECODE_DB at import and deleted it in afterAll, so
// later files in the same bun process opened a deleted database. The shared
// test preload DB is used instead, and its wipe is awaited here (it used to
// race the next test).
beforeEach(async () => {
  armedSessionIDs.length = 0
  startCalls.length = 0
  await resetDatabase()
})

describe("session cron arming", () => {
  it.instance("boot holds durable fires until a real session activates", () =>
    Effect.gen(function* () {
      const session = yield* Session.Service
      const boot = startCalls.find((c) => c.sessionID === "__file_cron__")
      expect(boot?.canFire?.()).toBe(false)

      const root = yield* session.create({ parentID: undefined as any })
      yield* session.activate(root.id)
      const activated = startCalls.find((c) => c.sessionID === root.id)
      expect(activated?.canFire?.()).toBe(true)
    }),
  )

  it.instance("root session arms cron on activation; create/boot/child does not", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance
      const dir = test.directory
      const session = yield* Session.Service
      // Durable project crons must keep a runtime without a user turn; the
      // file-only boot start owns no session tasks.
      expect(armedSessionIDs).toContain("__file_cron__")
      const root = yield* session.create({ parentID: undefined as any })
      // Creating or reading a root session is not an activation: a background
      // create must not take the process-wide scheduler.
      expect(armedSessionIDs).not.toContain(root.id)

      yield* session.activate(root.id)
      expect(armedSessionIDs).toContain(root.id)

      const child = yield* session.create({ parentID: root.id as any })
      yield* session.activate(child.id)
      expect(armedSessionIDs).not.toContain(child.id)
    }),
  )
})
