import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Memory } from "@opencode-ai/memory"
import { dreamMemoryScope } from "./memory-scope"
import { dreamMemoryScopeRefusal } from "@opencode-ai/core/tool/memory-path-guard"
import { Config } from "@/config/config"
import { isMemoryWriteEnabled } from "@/memory/write-gate"

export const MemoryGcTool = Tool.define(
  "memory_gc",
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const config = yield* Config.Service
    return {
      description:
        "Memory GC: retention sweep of near-duplicate progress.md records + duplicate sweep (same fingerprint and same body; keeps newest by last_indexed_at/id) + orphan-edge sweep. Safe deletions only, no merge or rewrite. It removes index rows, never the markdown files: a removed duplicate stays out of the index until its file changes, so the next search does not undo the dedup. Returns {removedRetention, removedDuplicates, removedOrphans, totalRemoved} where totalRemoved is the sum of the three.",
      parameters: Schema.Struct({}),
      execute: (_input: {}, ctx: Tool.Context) =>
        Effect.gen(function* () {
          if (!isMemoryWriteEnabled(yield* config.get()))
            throw new Error("memory writing disabled via memory.disable_write")
          const scope = yield* dreamMemoryScope(ctx.agent)
          // The retention sweep covers every scope, not the run's own.
          if (scope)
            throw new Error(
              dreamMemoryScopeRefusal({
                agentName: ctx.agent,
                mode: "write",
                scope,
                attempted: "memory_gc",
              }),
            )
          const result = yield* memory.gc()
          return {
            title: "memory_gc",
            output: JSON.stringify(result, null, 2),
            metadata: {},
          }
        }).pipe(Effect.orDie),
    }
  }),
)
