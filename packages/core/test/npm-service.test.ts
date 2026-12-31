import fs from "fs/promises"
import path from "path"
import { describe, expect, test } from "bun:test"
import { Effect, Option } from "effect"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { Global } from "@opencode-ai/core/global"
import { Npm as PackageNpm } from "@opencode-ai/core/npm"
import { Npm as SourceNpm } from "../src/npm"
import { tmpdir } from "./fixture/tmpdir"

const npmLayer = (cache: string, node: typeof PackageNpm.node) =>
  AppNodeBuilder.build(node, [[Global.node, Global.layerWith({ cache, state: path.join(cache, "state") })]])

const prepareCache = async (cache: string, spec: string, name: string) => {
  const dir = path.join(cache, "packages", PackageNpm.sanitize(spec))
  const pkg = path.join(dir, "node_modules", name)
  await fs.mkdir(pkg, { recursive: true })
  await fs.mkdir(path.join(dir, "node_modules", ".bin"), { recursive: true })
  await Bun.write(
    path.join(pkg, "package.json"),
    JSON.stringify({ name, version: "1.0.0", main: "index.js", exports: "./index.js" }),
  )
  await Bun.write(path.join(pkg, "index.js"), "export const ok = true\n")
  await Bun.write(path.join(dir, "node_modules", ".bin", "fixture-bin"), "#!/usr/bin/env node\n")
  return { dir, pkg }
}

describe("Npm service implementation", () => {
  test("both import paths expose the same single implementation", () => {
    expect(PackageNpm.Service).toBe(SourceNpm.Service)
    expect(PackageNpm.InstallFailedError).toBe(SourceNpm.InstallFailedError)
    expect(PackageNpm.sanitize).toBe(SourceNpm.sanitize)
    expect(PackageNpm.node).toBe(SourceNpm.node)
    expect(PackageNpm.layer).toBe(SourceNpm.layer)
    expect(PackageNpm.defaultLayer).toBe(SourceNpm.defaultLayer)
  })

  test("a package is found after an install into a symlinked cache", async () => {
    await using tmp = await tmpdir()
    const pkg = path.join(tmp.path, "local-pkg")
    await Bun.write(path.join(pkg, "package.json"), JSON.stringify({ name: "local-pkg", version: "1.0.0", main: "index.js" }))
    await Bun.write(path.join(pkg, "index.js"), "module.exports = 1\n")
    await fs.mkdir(path.join(tmp.path, "real"))
    const cache = path.join(tmp.path, "linked")
    await fs.symlink(path.join(tmp.path, "real"), cache)
    const entry = await PackageNpm.Service.use((npm) => npm.add(`file:${pkg}`)).pipe(
      Effect.provide(npmLayer(cache, PackageNpm.node)),
      Effect.runPromise,
    )
    expect(Option.isSome(entry.entrypoint)).toBe(true)
  }, 30_000)

  test("both import paths provide a working npm service", async () => {
    await using tmp = await tmpdir()
    const spec = "fixture-pkg@1.0.0"

    for (const [label, npmModule] of [
      ["package", PackageNpm],
      ["source", SourceNpm],
    ] as const) {
      const cache = path.join(tmp.path, label)
      const fixture = await prepareCache(cache, spec, "fixture-pkg")

      const result = await Effect.gen(function* () {
        const npm = yield* npmModule.Service
        const entry = yield* npm.add(spec)
        const bin = yield* npm.which(spec)
        const outdated = yield* npm.outdated("fixture-pkg", "1.0.0")
        return { entry, bin, outdated }
      }).pipe(Effect.scoped, Effect.provide(npmLayer(cache, npmModule.node)), Effect.runPromise)

      expect(result.entry.directory).toBe(fixture.pkg)
      expect(Option.isSome(result.entry.entrypoint)).toBe(true)
      if (Option.isSome(result.entry.entrypoint)) {
        expect(result.entry.entrypoint.value).toContain(path.join("fixture-pkg", "index.js"))
      }
      expect(Option.isSome(result.bin)).toBe(true)
      if (Option.isSome(result.bin)) {
        expect(result.bin.value).toContain("fixture-bin")
      }
      expect(result.outdated).toBe(false)
    }
  })
})
