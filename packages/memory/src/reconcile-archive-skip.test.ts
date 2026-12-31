// @ts-nocheck
// MIGMEM moves a retired project directory under memory/.archive/. reconcile()
// walked that subtree, parsePath rejected it, and every pass logged
// "path outside memory layout, skipping" once per archived .md file. This test
// pins the fix: the memory-root archive subtree is not walked, so it is neither
// indexed nor logged. A nested .archive directory is NOT the archive root and
// stays visible, because memory_add accepts free-form type path segments.
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { describe, expect, test, spyOn } from "bun:test"
import { Effect, Layer } from "effect"
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises"
import { tmpdir } from "os"
import path from "path"
import { Database } from "@opencode-ai/core/database/database"
import { Config } from "@opencode-ai/core/config/index"
import * as MemoryModule from "./service"
import { reconcileMemory } from "./reconcile"
import { MemoryFtsTable } from "./fts.sql"
const lockLayer = AppNodeBuilder.build(LayerNode.group([FSUtil.node, EffectFlock.node]))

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
  test("an archived file is neither indexed nor logged, but a nested .archive stays visible", async () => {
    const root = await mkdtemp(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "arcskip-"))
    const memoryRoot = path.join(root, "memory")
    const normal = path.join(memoryRoot, "projects", "dir-arcskip", "MEMORY.md")
    const nested = path.join(memoryRoot, "projects", "dir-arcskip", ".archive", "typed.md")
    const archiveDir = path.join(memoryRoot, ".archive", "arcskip-archive")
    const archived = path.join(archiveDir, "MEMORY.md")
    await mkdir(path.dirname(normal), { recursive: true })
    await mkdir(path.dirname(nested), { recursive: true })
    await mkdir(archiveDir, { recursive: true })
    await writeFile(normal, "# Arcskip normal project memory\n")
    await writeFile(nested, "# Arcskip nested type path\n")
    await writeFile(archived, "# Arcskip archived project memory\n")

    const dbLayer = Database.layerFromPath(":memory:")
    const configLayer = makeConfigLayer()
    const memoryLayer = Memory.layer.pipe(Layer.provide(Layer.mergeAll(dbLayer, configLayer, lockLayer)))
    const appLayer = Layer.mergeAll(memoryLayer, dbLayer, configLayer) as unknown as Layer.Layer<never, never, never>

    const warnSpy = spyOn(console, "warn").mockImplementation(() => {})
    try {
      const program = Effect.gen(function* () {
        yield* Memory.Service
        const db = (yield* Database.Service).db
        yield* reconcileMemory({ hordecode: memoryRoot }, db)
        return yield* db
          .select({ path: MemoryFtsTable.path })
          .from(MemoryFtsTable)
          .all()
          .pipe(Effect.orDie)
      })

      const rows = await Effect.runPromise(program.pipe(Effect.provide(appLayer), Effect.scoped))
      const paths = rows.map((r: { path: string }) => r.path)

      expect(paths).toContain(normal)
      expect(paths).toContain(nested)
      expect(paths).not.toContain(archived)
      const offending = warnSpy.mock.calls.filter((args) =>
        args.some((a) => typeof a === "string" && a.includes("path outside memory layout")),
      )
      expect(offending.length).toBe(0)
    } finally {
      warnSpy.mockRestore()
      await rm(root, { recursive: true, force: true }).catch(() => {})
    }
  })
})
