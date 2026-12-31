import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Memory } from "@opencode-ai/memory"
import { Session } from "@/session/session"
import { assertDreamScopeTarget, currentProjectScope, dreamMemoryScope } from "./memory-scope"
import { dreamMemoryPathAllowed } from "@opencode-ai/core/tool/memory-path-guard"

export const Parameters = Schema.Struct({
  limit: Schema.optional(Schema.Number).annotate({ description: "Max nodes to return (default 50, cap 200)" }),
  offset: Schema.optional(Schema.Number).annotate({ description: "Offset for pagination (default 0)" }),
  scope: Schema.optional(Schema.String).annotate({ description: "Filter by scope (global, projects, sessions, episodic, cc); when omitted, covers the current project and global memory" }),
  scope_id: Schema.optional(Schema.String).annotate({ description: "Filter by scope_id; another project is reached with its explicit scope_id" }),
  type: Schema.optional(Schema.String).annotate({ description: "Filter by type" }),
})

export const MemoryDumpTool = Tool.define(
  "memory_dump",
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const sessions = yield* Session.Service
    return {
      description: "Paginated read-only export of memory_fts — returns {nodes, total, limit, offset, edges: []} ordered by id ASC. Read-only, default limit 50 cap 200. Audit/debug surface for verifying memory_add / reconcile. With no scope argument the dump covers the current project plus global memory (project + global) and its label states that scope.",
      parameters: Parameters,
      execute: (input: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const scope = yield* dreamMemoryScope(ctx.agent)
          if (scope)
            assertDreamScopeTarget({
              agent: ctx.agent,
              scope,
              requested: { scope: input.scope, scope_id: input.scope_id },
            })
          const current = yield* currentProjectScope(ctx.sessionID, sessions)
          // The label states what an unscoped dump actually covers: the current
          // project plus global memory.
          const label = input.scope ? "memory_dump" : "memory_dump (project + global)"
          const result = yield* memory.dump({
            limit: input.limit,
            offset: input.offset,
            scope: input.scope,
            scope_id: input.scope_id,
            defaultProjectId: current.key,
            defaultSessionProject: { projectID: current.projectID, directory: current.directory },
            type: input.type,
          })
          // A dream run dumps its own scope only.
          if (!scope) {
            return {
              title: label,
              output: JSON.stringify(result, null, 2),
              metadata: {},
            }
          }
          const nodes = result.nodes.filter((node) =>
            dreamMemoryPathAllowed({ target: node.path, mode: "read", scope }),
          )
          return {
            title: label,
            output: JSON.stringify({ ...result, nodes, total: nodes.length }, null, 2),
            metadata: {},
          }
        }).pipe(Effect.orDie),
    }
  }),
)
