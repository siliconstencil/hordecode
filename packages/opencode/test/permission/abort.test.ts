import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { expect, test } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer, Logger } from "effect"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { Permission, forcedAskTimeoutMs } from "../../src/permission"
import { SessionID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const env = AppNodeBuilder.build(
  LayerNode.group([Permission.node, EventV2Bridge.node, CrossSpawnSpawner.node, InstanceStore.node]),
  [[InstanceStore.bootstrapNode, noopBootstrap]],
)
const it = testEffect(env)

const sessionID = SessionID.make("session_abort")
const request = (extra?: Partial<Parameters<Permission.Interface["ask"]>[0]>) => ({
  sessionID,
  permission: "edit",
  patterns: ["/some/never-allowed-path"],
  metadata: {},
  always: ["*"],
  ruleset: [],
  ...extra,
})

const waitForPending = (count: number) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* Effect.gen(function* () {
      while (true) {
        const list = yield* permission.list()
        if (list.length === count) return list
        yield* Effect.sleep("10 millis")
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: "1 second",
        orElse: () => Effect.fail(new Error(`timed out waiting for ${count} pending permission request(s)`)),
      }),
    )
  })

test("forcedAskTimeoutMs keeps valid values and rejects or clamps bad ones", () => {
  expect(forcedAskTimeoutMs(undefined)).toEqual({ timeoutMs: 60_000 })
  expect(forcedAskTimeoutMs("")).toEqual({ timeoutMs: 60_000 })
  expect(forcedAskTimeoutMs("300")).toEqual({ timeoutMs: 300 })
  expect(forcedAskTimeoutMs("60000")).toEqual({ timeoutMs: 60_000 })

  for (const raw of ["Infinity", "-Infinity", "NaN", "0", "-1", "abc"]) {
    const parsed = forcedAskTimeoutMs(raw)
    expect(parsed.timeoutMs).toBe(60_000)
    expect(parsed.warning).toContain("Forced-ask timeout must be a positive number of milliseconds")
  }

  const clamped = forcedAskTimeoutMs("999999999")
  expect(clamped.timeoutMs).toBe(3_600_000)
  expect(clamped.warning).toContain("clamping to 3600000 ms")
})

it.instance(
  "abort - a pending permission ask is rejected and the prompt is closed",
  () =>
    Effect.gen(function* () {
      const permission = yield* Permission.Service
      const events = yield* EventV2Bridge.Service
      const replied: Array<{ sessionID: string; requestID: string; reply: string }> = []
      const unsub = yield* events.listen((event) => {
        if (event.type === Permission.Event.Replied.type)
          replied.push(event.data as { sessionID: string; requestID: string; reply: string })
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsub)

      const controller = new AbortController()
      const started = Date.now()
      const fiber = yield* Effect.forkChild(permission.ask(request(), controller.signal))
      const pending = yield* waitForPending(1)
      const requestID = pending[0]!.id

      controller.abort()
      const exit = yield* Fiber.await(fiber)
      const elapsed = Date.now() - started

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(PermissionV1.RejectedError)
      expect(elapsed).toBeLessThan(1000)
      expect(replied).toContainEqual({ sessionID, requestID, reply: "reject" })
      expect(yield* permission.list()).toHaveLength(0)
    }),
  { git: true },
)

it.instance(
  "abort - an already aborted signal never creates a pending prompt",
  () =>
    Effect.gen(function* () {
      const permission = yield* Permission.Service
      const events = yield* EventV2Bridge.Service
      let asked = 0
      let replied = 0
      const unsub = yield* events.listen((event) => {
        if (event.type === Permission.Event.Asked.type) asked += 1
        if (event.type === Permission.Event.Replied.type) replied += 1
        return Effect.void
      })
      yield* Effect.addFinalizer(() => unsub)

      const controller = new AbortController()
      controller.abort()
      const exit = yield* Effect.exit(permission.ask(request(), controller.signal))

      expect(Exit.isFailure(exit)).toBe(true)
      if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toBeInstanceOf(PermissionV1.RejectedError)
      expect(asked).toBe(0)
      expect(replied).toBe(0)
      expect(yield* permission.list()).toHaveLength(0)
    }),
  { git: true },
)

it.instance(
  "skip-all - an invalid forced-ask timeout falls back to 60s with a visible warning",
  () =>
    Effect.gen(function* () {
      const permission = yield* Permission.Service
      yield* permission.setSkipAll(true)
      const previous = process.env["HORDECODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS"]
      process.env["HORDECODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS"] = "Infinity"

      const captured: unknown[] = []
      const logger = Logger.layer([
        Logger.make<unknown, void>((options) => {
          captured.push(options.message)
        }),
      ])
      const fiber = yield* permission
        .ask(request({ permission: "bash_delete", patterns: ["rm /some-file"], always: [] }))
        .pipe(Effect.provide(logger), Effect.forkScoped)

      yield* Effect.gen(function* () {
        expect(yield* waitForPending(1)).toHaveLength(1)
        yield* Effect.sleep("50 millis")
        expect(
          captured.some(
            (entry) =>
              Array.isArray(entry) &&
              typeof entry[0] === "string" &&
              entry[0].includes("Forced-ask timeout must be a positive number of milliseconds"),
          ),
        ).toBe(true)
        // The 60 s fallback has not fired after 50 ms, unlike the old immediate reject.
        expect((yield* permission.list())).toHaveLength(1)
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            yield* Fiber.interrupt(fiber)
            if (previous === undefined) delete process.env["HORDECODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS"]
            else process.env["HORDECODE_SKIP_ALL_FORCED_ASK_TIMEOUT_MS"] = previous
          }),
        ),
      )
    }),
  { git: true },
)
