// @ts-nocheck
// A spill moves a whole MEMORY.md section into MEMORY-<topic>.md. Every memory
// reader depends on the indexer still seeing that spill file, so a fact that
// left MEMORY.md must remain searchable from the spill file after reconcile().
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { mkdtemp, mkdir, rm, writeFile, readdir } from "fs/promises"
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

const entry = (prefix: string, index: number) => `${prefix} entry ${index} ${"x".repeat(48)}`

describe("reconcile memory spill", () => {
  test("indexes a spilled section so a moved fact stays searchable", async () => {
    const root = await mkdtemp(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "spillidx-"))
    const memoryRoot = path.join(root, "memory")
    const projectDir = path.join(memoryRoot, "projects", "dir-spill")
    const memoryFile = path.join(projectDir, "MEMORY.md")
    await mkdir(projectDir, { recursive: true })

    const canary = "the canary spill fact 7f3a stays searchable after the move"
    const knowledge = Array.from({ length: 240 }, (_, i) => entry("knowledge", i))
    knowledge[120] = canary
    const original = [
      "# Project memory",
      "",
      "## Project context",
      "- Small stable context.",
      "",
      "## Rules",
      "- Rule: keep owner directives.",
      "",
      "## Discovered durable knowledge",
      ...knowledge,
      "",
    ].join("\n")
    // The spill file is written the way the writer writes one (MiMo
    // checkpoint-retry.ts:178 extraction), not by the removed code spill.
    await writeFile(memoryFile, original.replace(knowledge.join("\n"), "- See MEMORY-discovered-durable-knowledge.md (240 entries)"))
    await writeFile(path.join(projectDir, "MEMORY-discovered-durable-knowledge.md"), ["# Discovered durable knowledge", "", ...knowledge, ""].join("\n"))

    const names = await readdir(projectDir)
    expect(names).toContain("MEMORY-discovered-durable-knowledge.md")

    const dbLayer = Database.layerFromPath(":memory:")
    const configLayer = makeConfigLayer()
    const memoryLayer = Memory.layer.pipe(Layer.provide(Layer.mergeAll(dbLayer, configLayer, lockLayer)))
    const appLayer = Layer.mergeAll(memoryLayer, dbLayer, configLayer) as unknown as Layer.Layer<never, never, never>

    try {
      const program = Effect.gen(function* () {
        yield* Memory.Service
        const db = (yield* Database.Service).db
        yield* reconcileMemory({ hordecode: memoryRoot }, db)
        return yield* db
          .select({ path: MemoryFtsTable.path, body: MemoryFtsTable.body })
          .from(MemoryFtsTable)
          .all()
          .pipe(Effect.orDie)
      })

      const rows = await Effect.runPromise(program.pipe(Effect.provide(appLayer), Effect.scoped))
      const spillRow = rows.find((r: { path: string }) => r.path.endsWith("MEMORY-discovered-durable-knowledge.md"))
      expect(spillRow).toBeDefined()
      expect(spillRow!.body).toContain(canary)

      const mainRow = rows.find((r: { path: string }) => r.path.endsWith(path.sep + "MEMORY.md"))
      expect(mainRow).toBeDefined()
      expect(mainRow!.body).toContain("## Rules")
      expect(mainRow!.body).not.toContain(canary)
      expect(mainRow!.body).toContain("- See MEMORY-discovered-durable-knowledge.md (240 entries)")
    } finally {
      await rm(root, { recursive: true, force: true }).catch(() => {})
    }
  })
})
