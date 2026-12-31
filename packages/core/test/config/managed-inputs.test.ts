import path from "path"
import fs from "fs/promises"
import { describe, expect, mock } from "bun:test"
import { Effect, Layer } from "effect"
import { tmpdir } from "../fixture/tmpdir"
import { testEffect } from "../lib/effect"

// Replace only the macOS managed-preferences reader so the location loader's
// ordering can be asserted on any platform. The mock is installed before the config
// module loads, so the loader binds this helper instead of the real platform read.
const realManaged = await import("../../src/config/managed")
const preferences = { text: undefined as string | undefined }
mock.module(path.resolve(import.meta.dir, "../../src/config/managed.ts"), () => ({
  ...realManaged,
  ConfigManaged: {
    ...realManaged.ConfigManaged,
    readManagedPreferences: async () =>
      preferences.text === undefined
        ? undefined
        : { source: "mobileconfig:test", text: preferences.text },
  },
}))
const { Config } = await import("@opencode-ai/core/config")
const { AppNodeBuilder } = await import("@opencode-ai/core/effect/app-node-builder")
const { LayerNode } = await import("@opencode-ai/core/effect/layer-node")
const { Global } = await import("@opencode-ai/core/global")
const { Location } = await import("@opencode-ai/core/location")
const { Policy } = await import("@opencode-ai/core/policy")
const { AbsolutePath } = await import("@opencode-ai/core/schema")
const { location } = await import("../fixture/location")

const it = testEffect(Layer.empty)

function testLayer(directory: string) {
  const locationLayer = Layer.succeed(
    Location.Service,
    Location.Service.of(
      location({ directory: AbsolutePath.make(directory) }, { projectDirectory: AbsolutePath.make(directory) }),
    ),
  )
  return AppNodeBuilder.build(LayerNode.group([Config.node, Policy.node]), [
    [Location.node, locationLayer],
    [Global.node, Global.layerWith({ config: path.join(directory, "global") })],
  ])
}

function withGlobalFiles(directory: string) {
  const global = path.join(directory, "global")
  return Effect.promise(async () => {
    await fs.mkdir(global, { recursive: true })
    await Promise.all([
      fs.writeFile(path.join(global, "config.json"), JSON.stringify({ username: "config-json" })),
      fs.writeFile(path.join(global, "hordecode.json"), JSON.stringify({ username: "hordecode-json" })),
    ])
  })
}

describe("managed config inputs", () => {
  it.live("applies managed preferences after global config.json and the global hordecode file", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        withGlobalFiles(tmp.path).pipe(
          Effect.flatMap(() =>
            Effect.sync(() => {
              preferences.text = JSON.stringify({ username: "managed-prefs" })
            }),
          ),
          Effect.flatMap(() =>
            Effect.gen(function* () {
              const config = yield* Config.Service
              const entries = yield* config.entries()
              const documents = entries.filter((entry) => entry.type === "document")

              expect(documents.map((document) => document.path)).toEqual([
                path.join(tmp.path, "global", "config.json"),
                path.join(tmp.path, "global", "hordecode.json"),
                "mobileconfig:test",
              ])
              expect(Config.latest(entries, "username")).toBe("managed-prefs")
            }).pipe(Effect.provide(testLayer(tmp.path))),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              preferences.text = undefined
            }),
          ),
        ),
      ),
    ),
  )

  it.live("leaves the global file winner unchanged when no managed preferences exist", () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir()),
      (tmp) => Effect.promise(() => tmp[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((tmp) =>
        withGlobalFiles(tmp.path).pipe(
          Effect.flatMap(() =>
            Effect.gen(function* () {
              const config = yield* Config.Service
              const entries = yield* config.entries()
              const documents = entries.filter((entry) => entry.type === "document")

              expect(documents.map((document) => document.path)).toEqual([
                path.join(tmp.path, "global", "config.json"),
                path.join(tmp.path, "global", "hordecode.json"),
              ])
              expect(Config.latest(entries, "username")).toBe("hordecode-json")
            }).pipe(Effect.provide(testLayer(tmp.path))),
          ),
        ),
      ),
    ),
  )
})
