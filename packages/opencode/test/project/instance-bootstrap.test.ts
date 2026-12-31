import { afterEach, expect, setDefaultTimeout, test } from "bun:test"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Location } from "@opencode-ai/core/location"
import { Npm } from "@opencode-ai/core/npm"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Memory } from "@opencode-ai/memory"
import { Cause, Effect, Exit, Fiber, Logger } from "effect"
import { bootstrap as cliBootstrap } from "../../src/cli/bootstrap"
import { InstanceBootstrap, reconcileMemoryOnBoot } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { TrustGate } from "../../src/project/trust-gate"
import { disposeAllInstances, tmpdirScoped } from "../fixture/fixture"
import { NpmTest } from "../fake/npm"
import { testEffect } from "../lib/effect"
import { waitGlobalBusEvent } from "../server/global-bus"

// First CLI bootstrap initializes AppRuntime (real npm reify for the fixture plugin);
// measured 3.7-3.8s alone and >15s in loaded full-suite runs. Align with package.json test budget.
setDefaultTimeout(30_000)

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([InstanceStore.node, CrossSpawnSpawner.node]), [
    [InstanceStore.bootstrapNode, InstanceBootstrap.node],
    [Location.node, Location.boundNode(Location.Ref.make({ directory: process.cwd() as Location.Ref["directory"] }))],
    // The fixture declares a file plugin; keep the real npm/arborist install out of the timed path.
    [Npm.node, NpmTest.noop],
  ]),
)

// InstanceBootstrap must run before any code touches the instance —
// originally tracked by PRs #25389 and #25449, now a permanent
// invariant. The plugin config hook writes a marker file; the test
// bodies deliberately avoid Plugin/config directly. The marker only
// appears if InstanceBootstrap ran at the instance boundary.
//
// The boundaries below are transport-agnostic and stay.

afterEach(async () => {
  await disposeAllInstances()
})

const bootstrapFixture = Effect.gen(function* () {
  const dir = yield* tmpdirScoped({ git: true })
  const marker = path.join(dir, "config-hook-fired")
  const pluginFile = path.join(dir, "plugin.ts")
  yield* Effect.promise(() =>
    Bun.write(
      pluginFile,
      [
        `const MARKER = ${JSON.stringify(marker)}`,
        "export default async () => ({",
        "  config: async () => {",
        '    await Bun.write(MARKER, "ran")',
        "  },",
        "})",
        "",
      ].join("\n"),
    ),
  )
  yield* Effect.promise(() =>
    Bun.write(
      path.join(dir, "opencode.json"),
      JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        plugin: [pathToFileURL(pluginFile).href],
      }),
    ),
  )
  // K2: project plugin code only loads for a trusted worktree.
  yield* Effect.promise(() => TrustGate.trust(dir))
  return { directory: dir, marker }
})

function waitDisposed(directory: string) {
  return waitGlobalBusEvent({
    message: "timed out waiting for CLI bootstrap instance disposal",
    predicate: (event) => event.payload.type === "server.instance.disposed" && event.directory === directory,
  })
}

it.live("InstanceStore.provide runs InstanceBootstrap before effect", () =>
  Effect.gen(function* () {
    const tmp = yield* bootstrapFixture
    const store = yield* InstanceStore.Service

    yield* store.provide({ directory: tmp.directory }, Effect.succeed("ok"))

    expect(existsSync(tmp.marker)).toBe(true)
  }),
)

it.live("CLI bootstrap runs InstanceBootstrap before callback", () =>
  Effect.gen(function* () {
    const tmp = yield* bootstrapFixture

    yield* Effect.promise(() => cliBootstrap(tmp.directory, async () => "ok"))

    expect(existsSync(tmp.marker)).toBe(true)
  }),
)

it.live("CLI bootstrap disposes the instance when the callback rejects", () =>
  Effect.gen(function* () {
    const tmp = yield* bootstrapFixture
    const disposed = yield* waitDisposed(tmp.directory).pipe(Effect.forkScoped({ startImmediately: true }))

    const exit = yield* Effect.promise(() =>
      cliBootstrap(tmp.directory, async () => Promise.reject(new Error("boom"))),
    ).pipe(Effect.exit)

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isFailure(exit)) expect(Cause.squash(exit.cause)).toMatchObject({ message: "boom" })
    yield* Fiber.join(disposed)
  }),
)

it.live("InstanceStore.reload runs InstanceBootstrap", () =>
  Effect.gen(function* () {
    const tmp = yield* bootstrapFixture
    const store = yield* InstanceStore.Service

    yield* store.reload({ directory: tmp.directory })

    expect(existsSync(tmp.marker)).toBe(true)
  }),
)

test("memory reconcile on boot runs the reconcile once", async () => {
  let calls = 0
  const memory = {
    reconcile: () =>
      Effect.sync(() => {
        calls++
        return { indexed: 0, pruned: 0 }
      }),
  }
  await Effect.runPromise(reconcileMemoryOnBoot(memory))
  expect(calls).toBe(1)
})

test("memory reconcile failure on boot is logged, not fatal", async () => {
  const memory = {
    reconcile: () => Effect.fail(new Error("boom")),
  } as unknown as Pick<Memory.Interface, "reconcile">
  const captured: unknown[] = []
  const logger = Logger.layer([
    Logger.make<unknown, void>((options) => {
      captured.push(options.message)
    }),
  ])
  const exit = await Effect.runPromiseExit(reconcileMemoryOnBoot(memory).pipe(Effect.provide(logger)))
  expect(Exit.isSuccess(exit)).toBe(true)
  expect(captured.some((entry) => Array.isArray(entry) && entry[0] === "memory reconcile failed")).toBe(true)
})

test("memory reconcile failure on boot notifies the supplied hook", async () => {
  const memory = {
    reconcile: () => Effect.fail(new Error("boom")),
  } as unknown as Pick<Memory.Interface, "reconcile">
  const notices: string[] = []
  await Effect.runPromise(
    reconcileMemoryOnBoot(memory, (message) =>
      Effect.sync(() => {
        notices.push(message)
      }),
    ),
  )
  expect(notices.length).toBe(1)
})
