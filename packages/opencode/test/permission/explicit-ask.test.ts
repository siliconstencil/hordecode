import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { expect } from "bun:test"
import { Cause, Effect, Exit, Fiber, Layer } from "effect"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { Permission } from "../../src/permission"
import { SessionID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const it = testEffect(
  AppNodeBuilder.build(
    LayerNode.group([Permission.node, EventV2Bridge.node, CrossSpawnSpawner.node, InstanceStore.node]),
    [[InstanceStore.bootstrapNode, noopBootstrap]],
  ),
)

const all: PermissionV1.Ruleset = [{ permission: "*", pattern: "*", action: "allow" }]
const request = (ruleset: PermissionV1.Ruleset, extra: { interactive?: boolean; target?: string } = {}) => ({
  sessionID: SessionID.make("ses_explicit"),
  permission: "webfetch_local",
  patterns: [extra.target ?? "127.0.0.1:3000"],
  always: [extra.target ?? "127.0.0.1:3000"],
  metadata: {},
  ruleset,
  ...(extra.interactive === undefined ? {} : { interactive: extra.interactive }),
})

const ask = (input: Parameters<Permission.Interface["ask"]>[0]) =>
  Permission.Service.use((permission) => permission.ask(input))

const pending = Effect.gen(function* () {
  const permission = yield* Permission.Service
  while (true) {
    const list = yield* permission.list()
    if (list.length) return list[0]!
    yield* Effect.sleep("10 millis")
  }
}).pipe(Effect.timeout("2 seconds"), Effect.orDie)

const answer = (requestID: PermissionV1.ID, reply: "once" | "always" | "reject") =>
  Permission.Service.use((permission) => permission.reply({ requestID, reply }))

it.instance("a wildcard allow does not answer webfetch_local, and skip-all does not either", () =>
  Effect.gen(function* () {
    yield* Permission.Service.use((permission) => permission.setSkipAll(true))
    const fiber = yield* ask(request(all)).pipe(Effect.forkScoped)
    const info = yield* pending
    expect(info.patterns).toEqual(["127.0.0.1:3000"])
    expect(info.forced).toBe(true)
    yield* answer(info.id, "reject")
    expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true)
  }),
)

it.instance("a rule that names webfetch_local allows it, a wildcard deny forbids it", () =>
  Effect.gen(function* () {
    yield* ask(request([...all, { permission: "webfetch_local", pattern: "*", action: "allow" }]))
    const exit = yield* ask(request([{ permission: "*", pattern: "*", action: "deny" }])).pipe(Effect.exit)
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(PermissionV1.DeniedError)
  }),
)

it.instance("a non-interactive caller is denied", () =>
  Effect.gen(function* () {
    const exit = yield* ask(request(all, { interactive: false })).pipe(Effect.exit)
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(Permission.NonInteractiveDeniedError)
  }),
)

it.instance("always is kept for that address only", () =>
  Effect.gen(function* () {
    const fiber = yield* ask(request(all)).pipe(Effect.forkScoped)
    yield* answer((yield* pending).id, "always")
    yield* Fiber.join(fiber)
    yield* ask(request(all))
    const other = yield* ask(request(all, { target: "10.0.0.5:80", interactive: false })).pipe(Effect.exit)
    expect(Exit.isFailure(other)).toBe(true)
  }),
)

it.instance("a wildcard allow does not answer protected_path_unresolved", () =>
  Effect.gen(function* () {
    const fiber = yield* ask({ ...request(all), permission: "protected_path_unresolved", patterns: ["/x/auth.json"], always: [] }).pipe(
      Effect.forkScoped,
    )
    const info = yield* pending
    expect(info.permission).toBe("protected_path_unresolved")
    yield* answer(info.id, "reject")
    expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true)
  }),
)

// Hordecode-own (TOCTOU guard): onShown runs only when a question is really ready, not when a rule allows.
it.instance("onShown runs only for a question that is really shown", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    let shown = 0
    yield* permission.ask(
      request([...all, { permission: "webfetch_local", pattern: "*", action: "allow" }]),
      undefined,
      () => shown++,
    )
    expect(shown).toBe(0)
    const fiber = yield* permission.ask(request(all), undefined, () => shown++).pipe(Effect.forkScoped)
    const info = yield* pending
    expect(shown).toBe(1)
    yield* answer(info.id, "reject")
    yield* Fiber.await(fiber)
  }),
)
