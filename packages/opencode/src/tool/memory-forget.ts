import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Memory } from "@opencode-ai/memory"
import { Session } from "@/session/session"
import { currentProjectKey, dreamMemoryScope } from "./memory-scope"
import { dreamMemoryScopeRefusal } from "@opencode-ai/core/tool/memory-path-guard"
import type { DreamMemoryScope } from "@opencode-ai/core/session/dream-scope"
import { Config } from "@/config/config"
import { isMemoryWriteEnabled } from "@/memory/write-gate"

export const Parameters = Schema.Struct({
  id: Schema.Number.annotate({ description: "Memory row id to remove (single id only, no query or bulk delete)" }),
  mode: Schema.optional(Schema.Literals(["archive", "hard"])).annotate({
    description: "archive (default) moves the file to memory/.archive/ with a sidecar; hard permanently removes it",
  }),
  dry_run: Schema.optional(Schema.Boolean).annotate({ description: "Preview the target without changing anything" }),
  reason: Schema.optional(Schema.String).annotate({ description: "Optional reason recorded in the archive sidecar" }),
  confirm_foreign: Schema.optional(Schema.Boolean).annotate({
    description: "Required for global or foreign project/session rows",
  }),
})

export function assertForgetAgent(agent: string, scope: DreamMemoryScope | undefined) {
  if (agent === "plan") throw new Error("memory_forget: plan mode cannot remove memory records")
  if (scope)
    throw new Error(
      dreamMemoryScopeRefusal({
        agentName: agent,
        mode: "write",
        scope,
        attempted: "memory_forget",
      }),
    )
}

export const MemoryForgetTool = Tool.define(
  "memory_forget",
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const sessions = yield* Session.Service
    const config = yield* Config.Service
    return {
      description:
        "Remove one memory record by id. Default mode=archive moves the markdown file under memory/.archive/ with a JSON sidecar and deletes the index row; mode=hard permanently removes both. Single id only, no query or bulk delete. This is index removal, not a privacy wipe: checkpoints, MEMORY.md, dream output and the archived copy are not cascaded. Current project and current session rows are allowed; global or foreign rows need confirm_foreign=true; cc rows are always refused (read-only). Episodic rows are refused in v1. Plan mode and dream/distill runs are refused. A human confirmation is required (forced ask).",
      parameters: Parameters,
      execute: (input: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          if (!input.dry_run && !isMemoryWriteEnabled(yield* config.get()))
            throw new Error("memory writing disabled via memory.disable_write")
          assertForgetAgent(ctx.agent, yield* dreamMemoryScope(ctx.agent))
          const ids = new Set<string>([ctx.sessionID])
          let cursor = ctx.sessionID
          for (let i = 0; i < 32; i++) {
            const info = yield* sessions.get(cursor).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (!info?.parentID || ids.has(info.parentID)) break
            ids.add(info.parentID)
            cursor = info.parentID
          }
          const request = {
            id: input.id,
            mode: input.mode,
            reason: input.reason,
            confirmForeign: input.confirm_foreign,
            projectKey: yield* currentProjectKey(ctx.sessionID, sessions),
            sessionIDs: [...ids],
            agent: ctx.agent,
            sessionID: ctx.sessionID,
          }
          const preview = yield* memory.forget({ ...request, dryRun: true })
          if (!input.dry_run)
            yield* ctx.ask({
              permission: "memory_forget",
              patterns: [preview.path],
              always: [],
              metadata: {
                id: preview.id,
                mode: preview.mode,
                scope: preview.scope,
                scope_id: preview.scope_id,
                type: preview.type,
                path: preview.path,
                bytes: preview.bytes,
                archived_path: preview.archived_path,
                reason: input.reason ?? null,
                confirm_foreign: input.confirm_foreign ?? false,
              },
            })
          const result = input.dry_run ? preview : yield* memory.forget({ ...request, dryRun: false })
          return {
            title: "memory_forget",
            output: JSON.stringify(result, null, 2) + "\n\nmemory_forget: index removal, not a privacy wipe.",
            metadata: {},
          }
        }).pipe(Effect.orDie),
    }
  }),
)
