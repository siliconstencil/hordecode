import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { Memory } from "@opencode-ai/memory"
import { Session } from "@/session/session"
import { assertDreamScopeTarget, currentProjectKey, dreamMemoryScope, resolveAddScope, WRITE_SCOPES } from "./memory-scope"
import { dreamMemoryScopeRefusal } from "@opencode-ai/core/tool/memory-path-guard"

export const Parameters = Schema.Struct({
  scope: Schema.optional(Schema.Literals(WRITE_SCOPES)).annotate({
    description: "Memory scope; defaults to the current project. Use global only for cross-project preferences.",
  }),
  scope_id: Schema.optional(Schema.String).annotate({
    description: "Scope id; defaults to the current project id (current session id for scope=sessions)",
  }),
  type: Schema.String.annotate({ description: "Memory type (concept, decision, free, ...)" }),
  body: Schema.String.annotate({ description: "Markdown body to persist" }),
  fingerprint: Schema.optional(Schema.String).annotate({ description: "Optional fingerprint; auto sha256(body) if omitted" }),
})

export const MemoryAddTool = Tool.define(
  "memory_add",
  Effect.gen(function* () {
    const memory = yield* Memory.Service
    const sessions = yield* Session.Service
    return {
      description:
        "Agent direct write to memory (ADD-only, gated by memory.disable_write). Persists an individual user fact immediately; project rules and architecture decisions belong in the project MEMORY.md. Not gated behind checkpoint close. Scope defaults to the current project; use global only for cross-project preferences and sessions only for facts tied to this session. Generates fingerprint via sha256(body) if omitted. Second insert with same fingerprint creates a second row (never overwrites). Syncs to FTS5 and optionally embeds async.",
      parameters: Parameters,
      execute: (input: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const scope = yield* dreamMemoryScope(ctx.agent)
          // A dream run writes its project memory only; global and session
          // memory are outside the scope it owns.
          if (scope && input.scope && input.scope !== "projects")
            throw new Error(
              dreamMemoryScopeRefusal({
                agentName: ctx.agent,
                mode: "write",
                scope,
                attempted: `scope=${input.scope}`,
              }),
            )
          const sessionIDs =
            input.scope === "sessions" && input.scope_id
              ? yield* Effect.gen(function* () {
                  const ids = new Set<string>([ctx.sessionID])
                  let cursor = ctx.sessionID
                  for (let i = 0; i < 32; i++) {
                    const info = yield* sessions
                      .get(cursor)
                      .pipe(Effect.catch(() => Effect.succeed(undefined)))
                    if (!info?.parentID || ids.has(info.parentID)) break
                    ids.add(info.parentID)
                    cursor = info.parentID
                  }
                  return [...ids]
                })
              : undefined
          const resolved = resolveAddScope({
            scope: input.scope,
            scope_id: input.scope_id,
            sessionID: ctx.sessionID,
            projectKey: yield* currentProjectKey(ctx.sessionID, sessions),
            sessionIDs,
          })
          const result = yield* memory.add({
            scope: resolved.scope,
            scope_id: resolved.scope_id,
            type: input.type,
            body: input.body,
            fingerprint: input.fingerprint,
          })
          return {
            title: "memory_add",
            output: JSON.stringify(result, null, 2),
            metadata: {},
          }
        }).pipe(Effect.orDie),
    }
  }),
)
