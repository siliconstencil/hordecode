// @ts-nocheck
// MIGMEM and memory_forget move archived files under memory/.archive/. reconcile()
// walked that subtree, parsePath rejected it, and every pass logged
// "path outside memory layout, skipping" once per archived file. This test pins
// the fix: the archive subtree is not walked, so it is neither indexed nor logged.
import { describe, expect, test, spyOn } from "bun:test"
import { Effect, Layer } from "effect"
import fs from "fs/promises"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import * as MemoryModule from "./service"
import { MemoryFtsTable } from "./fts.sql"

const Memory = { Service: MemoryModule.Service, layer: MemoryModule.layer }

function makeConfigLayer() {
  return Layer.succeed(Config.Service, {
    get: () => Effect.succeed({} as never),
    getGlobal: () => Effect.succeed({} as never),
    getConsoleState: () => Effect.succeed({ consoleManagedProviders: [], activeOrgName: undefined, switchableOrgCount: 0 } as never),
    update: () => Effect.succeed(undefined as never),
    updateGlobal: () => Effect.succeed({} as never),
    invalidate: () => Effect.succeed(undefined as never),
    directories: () => Effect.succeed([] as never),
    waitForDependencies: () => Effect.succeed(undefined as never),
  } as never)
}

describe("reconcile archive skip", () => {
  test("an archived file is neither indexed nor logged", async () => {
    const dbLayer = Database.layerFromPath(":memory:")
    const configLayer = makeConfigLayer()
    const memoryLayer = Memory.layer.pipe(Layer.provide(Layer.merge(dbLayer, configLayer)))
    const appLayer = Layer.mergeAll(memoryLayer, dbLayer, configLayer) as unknown as Layer.Layer<never, never, never>

    const root = Global.Path.memory
    const normal = path.join(root, "projects", "dir-arcskip", "MEMORY.md")
    const archiveDir = path.join(root, ".archive", "arcskip-archive")
    const archived = path.join(archiveDir, "MEMORY.md")
    await fs.mkdir(path.dirname(normal), { recursive: true })
    await fs.mkdir(archiveDir, { recursive: true })
    await fs.writeFile(normal, "# Arcskip normal project memory\n")
    await fs.writeFile(archived, "# Arcskip archived project memory\n")

    const warnSpy = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const program = Effect.gen(function* () {
        const mem = yield* Memory.Service
        yield* (mem as unknown as { reconcile: () => Effect.Effect<unknown> }).reconcile()
        const db = (yield* Database.Service).db
        return yield* db
          .select({ path: MemoryFtsTable.path })
          .from(MemoryFtsTable)
          .all()
          .pipe(Effect.orDie)
      })

      const rows = await Effect.runPromise(program.pipe(Effect.provide(appLayer), Effect.scoped))
      const paths = rows.map((r: { path: string }) => r.path)

      expect(paths).toContain(normal)
      expect(paths).not.toContain(archived)
      const offending = warnSpy.mock.calls.filter((args) =>
        args.some((a) => typeof a === "string" && a.includes("path outside memory layout")),
      )
      expect(offending.length).toBe(0)
    } finally {
      warnSpy.mockRestore()
      await fs.rm(archiveDir, { recursive: true, force: true }).catch(() => {})
      await fs.rm(normal, { force: true }).catch(() => {})
    }
  })
})
