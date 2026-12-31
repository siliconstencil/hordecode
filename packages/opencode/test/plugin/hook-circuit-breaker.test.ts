import { describe, expect } from "bun:test"
import { Effect, Logger } from "effect"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Npm } from "@opencode-ai/core/npm"
import path from "path"
import { pathToFileURL } from "url"
import { Account } from "../../src/account/account"
import { Auth } from "../../src/auth"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { Plugin } from "../../src/plugin/index"

import { TestInstance } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { AccountTest } from "../fake/account"
import { AuthTest } from "../fake/auth"
import { NpmTest } from "../fake/npm"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([Plugin.node, CrossSpawnSpawner.node]), [
    [Auth.node, AuthTest.empty],
    [Account.node, AccountTest.empty],
    [Npm.node, NpmTest.noop],
    [RuntimeFlags.node, RuntimeFlags.layer({ disableDefaultPlugins: true })],
  ]),
)
const systemHook = "experimental.chat.system.transform"

function withProject<A, E, R>(source: string, self: Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const test = yield* TestInstance
    const file = path.join(test.directory, "plugin.ts")
    yield* Effect.all(
      [
        Effect.promise(() => Bun.write(file, source)),
        Effect.promise(() =>
          Bun.write(
            path.join(test.directory, "opencode.json"),
            JSON.stringify(
              {
                $schema: "https://opencode.ai/config.json",
                plugin: [pathToFileURL(file).href],
              },
              null,
              2,
            ),
          ),
        ),
      ],
      { discard: true, concurrency: 2 },
    )
    return yield* self
  })
}

const triggerSystemTransform = Effect.fn("PluginTriggerTest.triggerSystemTransform")(function* () {
  const plugin = yield* Plugin.Service
  const out = { system: [] as string[] }
  yield* plugin.trigger(
    systemHook,
    {
      model: {
        providerID: ProviderV2.ID.anthropic,
        modelID: ModelV2.ID.make("claude-sonnet-4-6"),
      },
    },
    out,
  )
  return out.system
})


type Entry = { level: string; message: unknown[] }

function counterKey(label: string) {
  return `__hookBreaker_${label}_${Math.random().toString(36).slice(2)}`
}

function hookSource(key: string, behavior: string) {
  return [
    `globalThis[${JSON.stringify(key)}] = 0`,
    "export default async () => ({",
    `  ${JSON.stringify(systemHook)}: (_input, output) => {`,
    `    const n = ++globalThis[${JSON.stringify(key)}]`,
    "    output.system.push('mutated-' + n)",
    `    ${behavior}`,
    "  },",
    "})",
    "",
  ].join("\n")
}

const calls = (key: string) => (globalThis as Record<string, unknown>)[key] as number

function capture() {
  const entries: Entry[] = []
  const layer = Logger.layer([
    Logger.make<unknown, void>((options) => {
      entries.push({
        level: String(options.logLevel),
        message: Array.isArray(options.message) ? options.message : [options.message],
      })
    }),
  ])
  const has = (text: string) =>
    entries.some((e) => e.message.some((m) => typeof m === "string" && m.includes(text)))
  return { entries, layer, has }
}

describe("plugin.trigger circuit breaker", () => {
  it.instance("opens after three consecutive failures and skips further calls", () => {
    const key = counterKey("trip")
    return withProject(
      hookSource(key, 'throw new Error("boom")'),
      Effect.gen(function* () {
        const log = capture()
        for (let i = 0; i < 3; i++) {
          expect(yield* triggerSystemTransform().pipe(Effect.provide(log.layer))).toEqual([])
        }
        expect(calls(key)).toBe(3)
        expect(log.has("file hook failed, output rolled back")).toBe(true)
        expect(log.has("hook circuit-breaker open, skipping")).toBe(false)

        for (let i = 0; i < 4; i++) {
          expect(yield* triggerSystemTransform().pipe(Effect.provide(log.layer))).toEqual([])
        }
        expect(calls(key)).toBe(3)
        expect(log.has("hook circuit-breaker open, skipping")).toBe(true)
      }),
    )
  })

  it.instance("does not open below the threshold", () => {
    const key = counterKey("below")
    return withProject(
      hookSource(key, 'throw new Error("boom")'),
      Effect.gen(function* () {
        const log = capture()
        yield* triggerSystemTransform().pipe(Effect.provide(log.layer))
        yield* triggerSystemTransform().pipe(Effect.provide(log.layer))
        expect(calls(key)).toBe(2)
        expect(log.has("hook circuit-breaker open, skipping")).toBe(false)
        yield* triggerSystemTransform().pipe(Effect.provide(log.layer))
        expect(calls(key)).toBe(3)
      }),
    )
  })

  it.instance("a healthy hook never trips the breaker", () => {
    const key = counterKey("healthy")
    return withProject(
      hookSource(key, ""),
      Effect.gen(function* () {
        const log = capture()
        for (let i = 1; i <= 8; i++) {
          expect(yield* triggerSystemTransform().pipe(Effect.provide(log.layer))).toEqual([`mutated-${i}`])
        }
        expect(calls(key)).toBe(8)
        expect(log.has("hook circuit-breaker open, skipping")).toBe(false)
        expect(log.has("file hook failed")).toBe(false)
      }),
    )
  })

  it.instance("a success resets the consecutive failure count", () => {
    const key = counterKey("reset")
    // Fails on calls 1, 2, 4, 5 and succeeds on 3: never three failures in a row.
    return withProject(
      hookSource(key, "if (n !== 3) throw new Error('flaky')"),
      Effect.gen(function* () {
        const log = capture()
        for (let i = 0; i < 6; i++) yield* triggerSystemTransform().pipe(Effect.provide(log.layer))
        expect(calls(key)).toBe(6)
        expect(log.has("hook circuit-breaker open, skipping")).toBe(false)
      }),
    )
  })

  it.instance("rolls back partial output of a failing hook", () => {
    const key = counterKey("rollback")
    return withProject(
      hookSource(key, 'throw new Error("boom")'),
      Effect.gen(function* () {
        const plugin = yield* Plugin.Service
        const out = { system: ["kept"] }
        yield* plugin.trigger(systemHook, { model: { providerID: ProviderV2.ID.anthropic, modelID: ModelV2.ID.make("m") } }, out)
        expect(out.system).toEqual(["kept"])
      }),
    )
  })

  it.instance("the failure log reports the running count and when the circuit opens", () => {
    const key = counterKey("log")
    return withProject(
      hookSource(key, 'throw new Error("boom")'),
      Effect.gen(function* () {
        const log = capture()
        for (let i = 0; i < 3; i++) yield* triggerSystemTransform().pipe(Effect.provide(log.layer))
        const failures = log.entries
          .filter((e) => e.message.some((m) => m === "file hook failed, output rolled back"))
          .map((e) => JSON.stringify(e.message))
        expect(failures).toHaveLength(3)
        expect(failures[0]).toContain('"consecutiveFailures":1')
        expect(failures[0]).toContain('"circuitOpen":false')
        expect(failures[2]).toContain('"consecutiveFailures":3')
        expect(failures[2]).toContain('"circuitOpen":true')
      }),
    )
  })
})
