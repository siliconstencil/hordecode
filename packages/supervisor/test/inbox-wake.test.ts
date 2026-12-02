// OC1/A2 wake wiring: an InboxArrived event published by a direct inbox-table
// insert (registry stuck scan) must reach a drain + the session loop without a
// user turn. Modeled on cancel-terminal.test.ts: real Bus, fakes elsewhere.

import "./preload"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Effect, Layer, ManagedRuntime, Scope } from "effect"
import { Bus } from "@opencode-ai/bus"
import { Session } from "@opencode-ai/core/session"
import { SessionPrompt } from "@opencode-ai/core/session/prompt"
import { SessionRunState } from "@opencode-ai/core/session/run-state"
import { PluginV2 as Plugin } from "@opencode-ai/core/plugin"
import { TaskRegistry } from "@opencode-ai/task/registry"
import { Agent } from "@opencode-ai/agent/agent"
import { Config } from "@opencode-ai/core/config/index"
import { SupervisorRegistryService } from "@opencode-ai/supervisor"
import { Inbox } from "@opencode-ai/inbox"
import { sessionPromptRef } from "@opencode-ai/inbox/inbox-ref"
import { InboxArrived } from "../src/events"
import * as Supervisor from "../src/spawn"
import type { SessionID } from "@opencode-ai/core/session/schema"

const RECEIVER = "ses_inbox_wake_receiver" as SessionID
const RECEIVER_SUP = "main"

const drains: Array<[string, string]> = []
const loops: Array<{ sessionID: string; agentID: string }> = []

const scope = await Effect.runPromise(Scope.make())

const fakeDeps = Layer.mergeAll(
  Layer.succeed(Scope.Scope, scope),
  Layer.succeed(Session.Service, { get: () => Effect.succeed({ parentID: undefined }) } as never),
  Layer.succeed(Agent.Service, {} as never),
  Layer.succeed(SessionPrompt.Service, {} as never),
  Layer.succeed(SessionRunState.Service, {} as never),
  Layer.succeed(Plugin.Service, {} as never),
  Layer.succeed(TaskRegistry.Service, {} as never),
  Layer.succeed(Config.Service, { get: () => Effect.succeed({}) } as never),
  Layer.succeed(SupervisorRegistryService.Service, {
    instanceID: "inbox-wake-test",
    listActive: () => Effect.succeed([]),
  } as never),
  Layer.succeed(Inbox.Service, {
    send: () => Effect.succeed({ inboxID: "fake" }),
    drain: (sessionID: string, supervisorID: string) =>
      Effect.sync(() => {
        drains.push([sessionID, supervisorID])
        return 1
      }),
  } as never),
)

const runtime = ManagedRuntime.make(
  Supervisor.layer.pipe(Layer.provide(fakeDeps), Layer.provideMerge(Bus.layer)),
)
// The layer is built outside an Instance context, so its Bus subscription keys
// on the cwd fallback (InstanceState.context). Publish without an InstanceRef
// override so both sides resolve to the same directory, the way the app's
// instance-scoped runtime does in production.
const run = <A, E>(effect: Effect.Effect<A, E, Supervisor.Service | Bus.Service>) => runtime.runPromise(effect)

beforeAll(() => {
  sessionPromptRef.current = {
    loop: (input) =>
      Effect.sync(() => {
        loops.push({ sessionID: input.sessionID, agentID: input.agentID })
        return {} as never
      }),
    prompt: () => Effect.succeed({}),
  }
})

afterAll(async () => {
  sessionPromptRef.current = undefined
  await runtime.dispose()
  await Effect.runPromise(Scope.close(scope, undefined as never)).catch(() => undefined)
})

describe("InboxArrived wake", () => {
  test("a directly inserted inbox row reaches drain and the session loop", async () => {
    // The runtime builds lazily on first run; build it, then give the forked
    // subscription one scheduler turn before publishing.
    await runtime.runPromise(Effect.void)
    await new Promise((r) => setTimeout(r, 300))
    await run(
      Effect.gen(function* () {
        const bus = yield* Bus.Service
        yield* bus.publish(InboxArrived, {
          receiverSessionID: RECEIVER,
          receiverSupervisorID: RECEIVER_SUP,
          senderSessionID: "ses_inbox_wake_sender" as SessionID,
          senderSupervisorID: "general-x",
          inboxID: "inbox_row_1",
          type: "supervisor.stuck",
        })
      }),
    )

    for (let i = 0; i < 50 && loops.length === 0; i++) await new Promise((r) => setTimeout(r, 50))

    expect(drains).toContainEqual([RECEIVER, RECEIVER_SUP])
    expect(loops).toContainEqual({ sessionID: RECEIVER, agentID: RECEIVER_SUP })
  }, 20_000)

  test("a defect in one wake does not kill the subscription", async () => {
    // Live proof 2026-12-01: the first wake died on the loop (no provider in the
    // scratch home) and the stream stopped, missing every later InboxArrived.
    // Effect.ignore drops failures but not defects; the subscriber must survive.
    drains.length = 0
    let calls = 0
    sessionPromptRef.current = {
      loop: () => (++calls === 1 ? Effect.die(new Error("wake boom")) : Effect.sync(() => ({}) as never)),
      prompt: () => Effect.succeed({}),
    }

    for (const id of ["inbox_row_2", "inbox_row_3"]) {
      await run(
        Effect.gen(function* () {
          const bus = yield* Bus.Service
          yield* bus.publish(InboxArrived, {
            receiverSessionID: RECEIVER,
            receiverSupervisorID: RECEIVER_SUP,
            inboxID: id,
            type: "supervisor.stuck",
          })
        }),
      )
    }

    for (let i = 0; i < 50 && drains.length < 2; i++) await new Promise((r) => setTimeout(r, 50))
    expect(drains.filter(([sessionID]) => sessionID === RECEIVER).length).toBe(2)
  }, 20_000)
})
